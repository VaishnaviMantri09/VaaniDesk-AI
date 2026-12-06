"""Saved dispatch status changes and created tickets (local demo store).

- ``GET  /api/v1/dispatches/changes``  every saved status change, oldest first, with its webhook
  delivery. The frontend applies them on top of the sample dispatches.
- ``POST /api/v1/dispatches/changes``  save one change (re-checked here), then send the webhook.
- ``GET  /api/v1/tickets``             every created ticket, oldest first.
- ``GET  /api/v1/tickets/{id}``        one created ticket.
- ``POST /api/v1/tickets``             create a ticket (validated here), then send the webhook.

Loopback connections and allowed origins only (``require_local_demo``). A webhook failure is
reported in the response and never undoes the saved record.
"""

import asyncio

from fastapi import APIRouter, HTTPException, status

from app.api.deps import LocalDemoStoreDep, WebhookSenderDep
from app.schemas.actions import DemoStoreState
from app.schemas.operations import (
    DispatchChangeRequest,
    DispatchCreateRequest,
    SavedDispatch,
    SavedDispatchChange,
    SavedTicket,
    TicketCreateRequest,
    WebhookDelivery,
    WebhookDeliveryView,
)
from app.services.demo_store import DemoStore, DemoStoreError
from app.services.operations import (
    OperationRejected,
    create_dispatch,
    create_ticket,
    save_dispatch_change,
)
from app.services.webhooks import DeliveryNotFound, WebhookSender, attempt_delivery

dispatch_router = APIRouter(prefix="/dispatches", tags=["dispatches"])
ticket_router = APIRouter(prefix="/tickets", tags=["tickets"])


def unavailable(exc: DemoStoreError) -> HTTPException:
    return HTTPException(
        status_code=503,
        detail={"reasons": ["The local demo store could not be read or saved.", str(exc)]},
    )


def rejected(exc: OperationRejected) -> HTTPException:
    code = 409 if exc.conflict else 404 if exc.missing else 422
    return HTTPException(status_code=code, detail={"reasons": exc.reasons})


async def deliver_now(
    store: DemoStore, sender: WebhookSender | None, delivery: WebhookDelivery
) -> WebhookDeliveryView:
    """Sends a freshly queued event once. Errors are reported, never raised: the record stays."""
    if sender is None or delivery.status != "pending":
        return delivery.view()
    try:
        return await asyncio.to_thread(attempt_delivery, store, sender, delivery.id)
    except (DemoStoreError, DeliveryNotFound):
        return delivery.view().model_copy(
            update={"detail": "The delivery outcome could not be saved; check the deliveries list."}
        )


def latest_deliveries(state: DemoStoreState) -> dict[str, WebhookDeliveryView]:
    latest: dict[str, WebhookDeliveryView] = {}
    for delivery in state.webhook_deliveries:
        if delivery.record_id is not None:
            latest[delivery.record_id] = delivery.view()
    return latest


async def _snapshot(store: DemoStore) -> DemoStoreState:
    try:
        return await asyncio.to_thread(store.snapshot)
    except DemoStoreError as exc:
        raise unavailable(exc) from exc


@dispatch_router.get("", response_model=list[SavedDispatch])
async def list_dispatches(store: LocalDemoStoreDep) -> list[SavedDispatch]:
    state = await _snapshot(store)
    deliveries = latest_deliveries(state)
    return [SavedDispatch(dispatch=d, webhook=deliveries.get(d.id)) for d in state.dispatches]


@dispatch_router.post("", response_model=SavedDispatch, status_code=status.HTTP_201_CREATED)
async def add_dispatch(
    body: DispatchCreateRequest, store: LocalDemoStoreDep, sender: WebhookSenderDep
) -> SavedDispatch:
    try:
        dispatch, delivery = await asyncio.to_thread(
            create_dispatch, store, body, webhook_configured=sender is not None
        )
    except OperationRejected as exc:
        raise rejected(exc) from exc
    except DemoStoreError as exc:
        raise unavailable(exc) from exc
    return SavedDispatch(dispatch=dispatch, webhook=await deliver_now(store, sender, delivery))


@dispatch_router.get("/changes", response_model=list[SavedDispatchChange])
async def list_dispatch_changes(store: LocalDemoStoreDep) -> list[SavedDispatchChange]:
    state = await _snapshot(store)
    deliveries = latest_deliveries(state)
    return [
        SavedDispatchChange(change=c, webhook=deliveries.get(c.id)) for c in state.dispatch_changes
    ]


@dispatch_router.post(
    "/changes", response_model=SavedDispatchChange, status_code=status.HTTP_201_CREATED
)
async def add_dispatch_change(
    body: DispatchChangeRequest, store: LocalDemoStoreDep, sender: WebhookSenderDep
) -> SavedDispatchChange:
    try:
        change, delivery = await asyncio.to_thread(
            save_dispatch_change, store, body, webhook_configured=sender is not None
        )
    except OperationRejected as exc:
        raise rejected(exc) from exc
    except DemoStoreError as exc:
        raise unavailable(exc) from exc
    return SavedDispatchChange(change=change, webhook=await deliver_now(store, sender, delivery))


@dispatch_router.get("/{dispatch_id}", response_model=SavedDispatch)
async def get_dispatch(dispatch_id: str, store: LocalDemoStoreDep) -> SavedDispatch:
    state = await _snapshot(store)
    dispatch = next((d for d in state.dispatches if d.id == dispatch_id), None)
    if dispatch is None:
        raise HTTPException(
            status_code=404, detail={"reasons": [f"No saved dispatch {dispatch_id}."]}
        )
    return SavedDispatch(dispatch=dispatch, webhook=latest_deliveries(state).get(dispatch.id))


@ticket_router.get("", response_model=list[SavedTicket])
async def list_tickets(store: LocalDemoStoreDep) -> list[SavedTicket]:
    state = await _snapshot(store)
    deliveries = latest_deliveries(state)
    return [SavedTicket(ticket=t, webhook=deliveries.get(t.id)) for t in state.tickets]


@ticket_router.get("/{ticket_id}", response_model=SavedTicket)
async def get_ticket(ticket_id: str, store: LocalDemoStoreDep) -> SavedTicket:
    state = await _snapshot(store)
    ticket = next((t for t in state.tickets if t.id == ticket_id), None)
    if ticket is None:
        raise HTTPException(status_code=404, detail={"reasons": [f"No saved ticket {ticket_id}."]})
    return SavedTicket(ticket=ticket, webhook=latest_deliveries(state).get(ticket.id))


@ticket_router.post("", response_model=SavedTicket, status_code=status.HTTP_201_CREATED)
async def add_ticket(
    body: TicketCreateRequest, store: LocalDemoStoreDep, sender: WebhookSenderDep
) -> SavedTicket:
    try:
        ticket, delivery = await asyncio.to_thread(
            create_ticket, store, body, webhook_configured=sender is not None
        )
    except OperationRejected as exc:
        raise rejected(exc) from exc
    except DemoStoreError as exc:
        raise unavailable(exc) from exc
    return SavedTicket(ticket=ticket, webhook=await deliver_now(store, sender, delivery))
