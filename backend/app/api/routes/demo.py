"""GET ``/api/v1/demo/records``: what the live assistant saved, for inspection after a session.

Read only. Returns the local demo store's records, newest first: confirmed stock updates,
workflow runs, handoffs, uploaded SOPs and the recent audit log, plus an honest status of every
integration (real, local demo, or not implemented). Conversations are not recorded, so there are
no session transcripts to return. Loopback connections only (``require_local_demo``).
"""

import asyncio
from typing import Literal

from fastapi import APIRouter
from pydantic import AwareDatetime, BaseModel

from app.api.deps import LocalDemoStoreDep, SettingsDep
from app.core.config import BACKEND_DIR, Settings
from app.schemas.actions import (
    AuditEntry,
    HandoffRecord,
    StockAdjustmentRecord,
    WorkflowRunRecord,
)
from app.schemas.knowledge import UploadedDocument
from app.services.demo_store import DemoStoreError, ist_now

router = APIRouter(prefix="/demo", tags=["demo"])

MAX_AUDIT_SHOWN = 100

IntegrationStatusKind = Literal["real", "local_demo", "not_implemented", "off"]


class IntegrationStatus(BaseModel):
    id: str
    label: str
    status: IntegrationStatusKind
    detail: str


class DocumentSummary(BaseModel):
    id: str
    title: str
    file_name: str
    section_headings: list[str]
    size_bytes: int
    uploaded_at: AwareDatetime


class DemoRecords(BaseModel):
    store_file: str
    generated_at: AwareDatetime
    readable: bool
    problem: str | None = None
    stock_adjustments: list[StockAdjustmentRecord]
    workflow_runs: list[WorkflowRunRecord]
    handoffs: list[HandoffRecord]
    documents: list[DocumentSummary]
    audit: list[AuditEntry]
    integrations: list[IntegrationStatus]


def integration_statuses(settings: Settings) -> list[IntegrationStatus]:
    """Every integration the PPT mentions, labelled by what actually runs in this backend."""
    voice: IntegrationStatus
    if not settings.live_voice_enabled:
        voice = IntegrationStatus(
            id="gemini_live",
            label="Gemini Live voice",
            status="off",
            detail="LIVE_VOICE_ENABLED is false, so no live session can start.",
        )
    elif settings.live_voice_mode == "gemini":
        voice = IntegrationStatus(
            id="gemini_live",
            label="Gemini Live voice",
            status="real",
            detail=f"Real, billed Gemini Live sessions ({settings.gemini_live_model}, "
            f"{settings.live_location}) after the page's billing confirmation.",
        )
    else:
        voice = IntegrationStatus(
            id="gemini_live",
            label="Gemini Live voice",
            status="local_demo",
            detail=f"Backend in {settings.live_voice_mode} mode: no Gemini calls are made.",
        )
    handoff = (
        IntegrationStatus(
            id="handoff",
            label="Human handoff",
            status="real",
            detail="Confirmed handoffs are also POSTed once to the configured webhook "
            "(HANDOFF_WEBHOOK_URL). Each record shows whether it was accepted.",
        )
        if settings.handoff_webhook_url is not None
        else IntegrationStatus(
            id="handoff",
            label="Human handoff",
            status="local_demo",
            detail="Saved in the local demo handoff queue. No supervisor or person is contacted.",
        )
    )
    webhook = (
        IntegrationStatus(
            id="crm_erp",
            label="Generic webhook (dispatch and ticket events)",
            status="real",
            detail="Saved dispatch changes and new tickets are POSTed to the configured generic "
            "webhook (INTEGRATION_WEBHOOK_URL). Not a connection to any named CRM or ERP.",
        )
        if settings.integration_webhook_url is not None
        else IntegrationStatus(
            id="crm_erp",
            label="Generic webhook (dispatch and ticket events)",
            status="off",
            detail="INTEGRATION_WEBHOOK_URL is unset, so events are recorded as not sent. No "
            "CRM or ERP connection exists.",
        )
    )
    return [
        voice,
        handoff,
        IntegrationStatus(
            id="sop_search",
            label="SOP answers",
            status="local_demo",
            detail="Local keyword (BM25) search over uploaded SOP files. "
            "Not Vertex AI Search, Vector Search or embeddings.",
        ),
        IntegrationStatus(
            id="stock_updates",
            label="Stock updates",
            status="local_demo",
            detail="Applied on top of the products saved in the local store. No external "
            "inventory system.",
        ),
        IntegrationStatus(
            id="purchasing",
            label="Reorder requests",
            status="local_demo",
            detail="Recorded in the local demo store (simulated). No supplier or purchasing "
            "system is contacted.",
        ),
        IntegrationStatus(
            id="out_of_stock_report",
            label="Out-of-stock reports",
            status="local_demo",
            detail="Placed in the local demo outbox (simulated). No message is sent.",
        ),
        IntegrationStatus(
            id="dispatch_logging",
            label="Dispatch logging",
            status="local_demo",
            detail="Status changes on /dispatches are saved in the local demo store and survive "
            "a reload. Not available to the voice assistant yet.",
        ),
        IntegrationStatus(
            id="ticket_creation",
            label="Ticket creation",
            status="local_demo",
            detail="Tickets created on /tickets are saved in the local demo store. Not "
            "available to the voice assistant yet.",
        ),
        webhook,
    ]


def _store_label(settings: Settings) -> str:
    path = settings.demo_store_path.resolve()
    try:
        return f"backend/{path.relative_to(BACKEND_DIR)}"
    except ValueError:
        return path.name


@router.get("/records", response_model=DemoRecords)
async def demo_records(store: LocalDemoStoreDep, settings: SettingsDep) -> DemoRecords:
    integrations = integration_statuses(settings)
    try:
        state = await asyncio.to_thread(store.snapshot)
    except DemoStoreError as exc:
        return DemoRecords(
            store_file=_store_label(settings),
            generated_at=ist_now(),
            readable=False,
            problem=str(exc).replace(str(settings.demo_store_path), _store_label(settings)),
            stock_adjustments=[],
            workflow_runs=[],
            handoffs=[],
            documents=[],
            audit=[],
            integrations=integrations,
        )
    return DemoRecords(
        store_file=_store_label(settings),
        generated_at=ist_now(),
        readable=True,
        stock_adjustments=list(reversed(state.stock_adjustments)),
        workflow_runs=list(reversed(state.workflow_runs)),
        handoffs=list(reversed(state.handoffs)),
        documents=[document_summary(d) for d in reversed(state.documents)],
        audit=list(reversed(state.audit))[:MAX_AUDIT_SHOWN],
        integrations=integrations,
    )


def document_summary(document: UploadedDocument) -> DocumentSummary:
    return DocumentSummary(
        id=document.id,
        title=document.title,
        file_name=document.file_name,
        section_headings=[s.heading for s in document.sections],
        size_bytes=document.size_bytes,
        uploaded_at=document.uploaded_at,
    )
