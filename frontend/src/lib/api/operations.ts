import { accessReady, isLocalBackend, withPasscode } from "@/lib/api/access";
import { env } from "@/lib/env";
import type { CustomerId, DispatchId, ISODateTime, LanguageCode, MemberId, Priority, ProductId, TicketId } from "@/lib/domain/common";
import type { Dispatch, DispatchItem, DispatchStatus, DispatchStatusChange } from "@/lib/domain/dispatches";
import type { Ticket, TicketCategory, TicketChannel, TicketStatus } from "@/lib/domain/tickets";

/*
 * Saved dispatch status changes, created tickets and the generic outbound webhook
 * (backend/app/api/routes/{operations,integrations}.py). Everything is stored in the backend's
 * local demo store; the webhook is a generic JSON POST, not a CRM/ERP connector. The backend
 * answers this computer only. Responses are untrusted input and are checked before use.
 */

export class OperationError extends Error {
  readonly status: number;
  readonly reasons: string[];

  constructor(status: number, reasons: string[]) {
    super(reasons.join(" "));
    this.name = "OperationError";
    this.status = status;
    this.reasons = reasons;
  }
}

/** A reader-facing explanation of any failure from these calls. */
export function describeOperationError(error: unknown): string {
  if (error instanceof OperationError) return error.reasons.join(" ");
  return isLocalBackend()
    ? "The VaaniDesk backend could not be reached, so nothing was saved. Start the backend and try again."
    : "The VaaniDesk backend could not be reached, so nothing was saved. Try again in a moment.";
}

async function call(path: string, init?: RequestInit): Promise<unknown> {
  await accessReady();
  const headers = withPasscode(new Headers(init?.headers));
  headers.set("Accept", "application/json");
  if (init?.body) headers.set("Content-Type", "application/json");
  const response = await fetch(`${env.apiBaseUrl}${path}`, { ...init, headers, cache: "no-store" });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = isObject(body) ? body.detail : null;
    const reasons =
      isObject(detail) && Array.isArray(detail.reasons)
        ? detail.reasons.filter((r): r is string => typeof r === "string")
        : typeof detail === "string"
          ? [detail]
          : [];
    throw new OperationError(response.status, reasons.length > 0 ? reasons : [`The backend answered HTTP ${response.status}.`]);
  }
  return body;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/* ─── Webhook delivery ───────────────────────────────────────────────────────────────────────── */

export type WebhookDeliveryStatus = "not_configured" | "pending" | "delivered" | "failed";

export type WebhookDelivery = {
  id: string;
  eventId: string;
  eventType: string;
  recordId: string | null;
  status: WebhookDeliveryStatus;
  attempts: number;
  httpStatus: number | null;
  detail: string;
  createdAt: ISODateTime;
  lastAttemptAt: ISODateTime | null;
};

const DELIVERY_STATUSES: readonly WebhookDeliveryStatus[] = ["not_configured", "pending", "delivered", "failed"];

export const WEBHOOK_STATUS_LABELS: Record<WebhookDeliveryStatus, string> = {
  not_configured: "Webhook not configured",
  pending: "Webhook pending",
  delivered: "Webhook delivered",
  failed: "Webhook failed",
};

export function parseDelivery(raw: unknown): WebhookDelivery | null {
  if (!isObject(raw)) return null;
  const id = str(raw.id);
  const status = DELIVERY_STATUSES.find((s) => s === raw.status);
  const createdAt = str(raw.created_at);
  if (!id || !status || !createdAt) return null;
  return {
    id,
    eventId: str(raw.event_id) ?? "",
    eventType: str(raw.event_type) ?? "",
    recordId: str(raw.record_id),
    status,
    attempts: num(raw.attempts) ?? 0,
    httpStatus: num(raw.http_status),
    detail: str(raw.detail) ?? "",
    createdAt,
    lastAttemptAt: str(raw.last_attempt_at),
  };
}

/* ─── Dispatches (Scope A) ──────────────────────────────────────────────────────────────────── */

export type SavedDispatch = { dispatch: Dispatch; recordedAt: ISODateTime; webhook: WebhookDelivery | null };

export type DispatchCreateRequest = {
  customerId: CustomerId;
  orderRef?: string | null;
  destinationCity?: string | null;
  destinationState?: string | null;
  items: DispatchItem[];
  assigneeId: MemberId | null;
  scheduledFor?: ISODateTime | null;
  expectedBy?: ISODateTime | null;
};

export function parseSavedDispatch(raw: unknown): SavedDispatch | null {
  if (!isObject(raw) || !isObject(raw.dispatch)) return null;
  const d = raw.dispatch;
  const id = str(d.id);
  const orderRef = str(d.order_ref);
  const customerId = str(d.customer_id);
  const status = dispatchStatus(d.status);
  const createdAt = str(d.created_at);
  const scheduledFor = str(d.scheduled_for);
  const expectedBy = str(d.expected_by);
  const updatedAt = str(d.updated_at);
  const recordedAt = str(d.recorded_at);
  if (
    !id?.startsWith("DSP-") ||
    !orderRef?.startsWith("SO-") ||
    !customerId?.startsWith("CUS-") ||
    !status ||
    !createdAt ||
    !scheduledFor ||
    !expectedBy ||
    !updatedAt ||
    !recordedAt ||
    !isObject(d.destination) ||
    !Array.isArray(d.items)
  ) {
    return null;
  }
  const city = str(d.destination.city);
  const state = str(d.destination.state);
  if (!city || !state) return null;
  const items: DispatchItem[] = [];
  for (const item of d.items) {
    if (!isObject(item)) return null;
    const productId = str(item.product_id);
    const quantity = num(item.quantity);
    if (!productId?.startsWith("PRD-") || quantity === null || quantity < 1) return null;
    items.push({ productId: productId as ProductId, quantity });
  }
  if (items.length === 0) return null;
  const assigneeId = str(d.assignee_id);
  return {
    dispatch: {
      id: id as DispatchId,
      orderRef: orderRef as `SO-${string}`,
      customerId: customerId as CustomerId,
      destination: { city, state },
      items,
      status,
      assigneeId: assigneeId?.startsWith("TM-") ? (assigneeId as MemberId) : null,
      createdAt,
      scheduledFor,
      expectedBy,
      dispatchedAt: str(d.dispatched_at),
      deliveredAt: str(d.delivered_at),
      updatedAt,
    },
    recordedAt,
    webhook: parseDelivery(raw.webhook),
  };
}

export async function fetchSavedDispatches(): Promise<SavedDispatch[]> {
  return parseList(await call("/api/v1/dispatches"), parseSavedDispatch);
}

export async function fetchSavedDispatch(id: string): Promise<SavedDispatch | null> {
  try {
    return parseSavedDispatch(await call(`/api/v1/dispatches/${encodeURIComponent(id)}`));
  } catch (error) {
    if (error instanceof OperationError && error.status === 404) return null;
    throw error;
  }
}

export async function createDispatch(request: DispatchCreateRequest): Promise<SavedDispatch> {
  const raw = await call("/api/v1/dispatches", {
    method: "POST",
    body: JSON.stringify({
      customer_id: request.customerId,
      order_ref: request.orderRef || null,
      destination_city: request.destinationCity || null,
      destination_state: request.destinationState || null,
      items: request.items.map((item) => ({ product_id: item.productId, quantity: item.quantity })),
      assignee_id: request.assigneeId,
      scheduled_for: request.scheduledFor || null,
      expected_by: request.expectedBy || null,
    }),
  });
  const saved = parseSavedDispatch(raw);
  if (!saved) throw new OperationError(500, ["The backend saved the dispatch but its answer could not be read. Reload the page."]);
  return saved;
}

/* ─── Dispatch status changes ───────────────────────────────────────────────────────────────── */

export type SavedDispatchChange = {
  id: string;
  /** The ledger entry the pages apply on top of the sample dispatch. */
  entry: DispatchStatusChange;
  orderRef: string;
  recordedAt: ISODateTime;
  webhook: WebhookDelivery | null;
};

export type DispatchChangeRequest = {
  dispatchId: DispatchId;
  previousStatus: DispatchStatus;
  newStatus: DispatchStatus;
  reason: string;
};

const DISPATCH_STATUSES: readonly DispatchStatus[] = ["scheduled", "packed", "in-transit", "delivered", "cancelled"];
const dispatchStatus = (value: unknown) => DISPATCH_STATUSES.find((s) => s === value) ?? null;

export function parseSavedDispatchChange(raw: unknown): SavedDispatchChange | null {
  if (!isObject(raw) || !isObject(raw.change)) return null;
  const c = raw.change;
  const id = str(c.id);
  const sequence = num(c.sequence);
  const dispatchId = str(c.dispatch_id);
  const previousStatus = dispatchStatus(c.previous_status);
  const newStatus = dispatchStatus(c.new_status);
  const effectiveAt = str(c.effective_at);
  const recordedAt = str(c.recorded_at);
  if (!id || sequence === null || !dispatchId?.startsWith("DSP-") || !previousStatus || !newStatus || !effectiveAt || !recordedAt) return null;
  return {
    id,
    entry: {
      sequence,
      dispatchId: dispatchId as DispatchId,
      previousStatus,
      newStatus,
      reason: str(c.reason),
      effectiveAt,
      execution: "saved",
    },
    orderRef: str(c.order_ref) ?? "",
    recordedAt,
    webhook: parseDelivery(raw.webhook),
  };
}

function parseList<T>(raw: unknown, parse: (item: unknown) => T | null): T[] {
  return Array.isArray(raw) ? raw.flatMap((item) => parse(item) ?? []) : [];
}

export async function fetchDispatchChanges(): Promise<SavedDispatchChange[]> {
  return parseList(await call("/api/v1/dispatches/changes"), parseSavedDispatchChange);
}

export async function saveDispatchChange(request: DispatchChangeRequest): Promise<SavedDispatchChange> {
  const raw = await call("/api/v1/dispatches/changes", {
    method: "POST",
    body: JSON.stringify({
      dispatch_id: request.dispatchId,
      previous_status: request.previousStatus,
      new_status: request.newStatus,
      reason: request.reason,
    }),
  });
  const saved = parseSavedDispatchChange(raw);
  if (!saved) throw new OperationError(500, ["The backend saved the change but its answer could not be read. Reload the page."]);
  return saved;
}

/* ─── Tickets ───────────────────────────────────────────────────────────────────────────────── */

export type SavedTicket = { ticket: Ticket; recordedAt: ISODateTime; webhook: WebhookDelivery | null };

export type TicketCreateRequest = {
  customerId: CustomerId;
  subject: string;
  summary: string;
  category: TicketCategory;
  priority: Priority;
  channel: TicketChannel;
  language: LanguageCode;
  assigneeId: MemberId | null;
  dispatchId: DispatchId | null;
};

const TICKET_STATUSES: readonly TicketStatus[] = ["open", "in-progress", "waiting-on-customer", "resolved", "closed"];
const CATEGORIES: readonly TicketCategory[] = ["delivery", "product-quality", "billing", "returns", "order-change", "general"];
const CHANNELS: readonly TicketChannel[] = ["phone", "whatsapp", "email", "voice-assistant"];
const PRIORITY_VALUES: readonly Priority[] = ["low", "medium", "high", "urgent"];
const LANGUAGES: readonly LanguageCode[] = ["en-IN", "hi-IN", "mr-IN"];
const pick = <T extends string>(values: readonly T[], value: unknown): T | null => values.find((v) => v === value) ?? null;

export function parseSavedTicket(raw: unknown): SavedTicket | null {
  if (!isObject(raw) || !isObject(raw.ticket)) return null;
  const t = raw.ticket;
  const id = str(t.id);
  const customerId = str(t.customer_id);
  const subject = str(t.subject);
  const summary = str(t.summary);
  const category = pick(CATEGORIES, t.category);
  const priority = pick(PRIORITY_VALUES, t.priority);
  const status = pick(TICKET_STATUSES, t.status);
  const channel = pick(CHANNELS, t.channel);
  const language = pick(LANGUAGES, t.language);
  const createdAt = str(t.created_at);
  const recordedAt = str(t.recorded_at);
  if (!id?.startsWith("TKT-") || !customerId?.startsWith("CUS-") || !subject || !summary || !category || !priority || !status || !channel || !language || !createdAt || !recordedAt) {
    return null;
  }
  const assigneeId = str(t.assignee_id);
  const dispatchId = str(t.dispatch_id);
  return {
    ticket: {
      id: id as TicketId,
      customerId: customerId as CustomerId,
      subject,
      summary,
      category,
      priority,
      status,
      channel,
      language,
      assigneeId: assigneeId?.startsWith("TM-") ? (assigneeId as MemberId) : null,
      related: dispatchId?.startsWith("DSP-") ? [{ kind: "dispatch", id: dispatchId as DispatchId }] : [],
      createdAt,
      updatedAt: createdAt,
      resolvedAt: null,
    },
    recordedAt,
    webhook: parseDelivery(raw.webhook),
  };
}

export async function fetchSavedTickets(): Promise<SavedTicket[]> {
  return parseList(await call("/api/v1/tickets"), parseSavedTicket);
}

export async function fetchSavedTicket(id: string): Promise<SavedTicket | null> {
  try {
    return parseSavedTicket(await call(`/api/v1/tickets/${encodeURIComponent(id)}`));
  } catch (error) {
    if (error instanceof OperationError && error.status === 404) return null;
    throw error;
  }
}

export async function createTicket(request: TicketCreateRequest): Promise<SavedTicket> {
  const raw = await call("/api/v1/tickets", {
    method: "POST",
    body: JSON.stringify({
      customer_id: request.customerId,
      subject: request.subject,
      summary: request.summary,
      category: request.category,
      priority: request.priority,
      channel: request.channel,
      language: request.language,
      assignee_id: request.assigneeId,
      dispatch_id: request.dispatchId,
    }),
  });
  const saved = parseSavedTicket(raw);
  if (!saved) throw new OperationError(500, ["The backend saved the ticket but its answer could not be read. Reload the page."]);
  return saved;
}

/* ─── Generic webhook ───────────────────────────────────────────────────────────────────────── */

export type ReceivedEvent = {
  receivedAt: ISODateTime;
  eventId: string | null;
  eventType: string | null;
  recordId: string | null;
  signature: string;
  accepted: boolean;
  httpStatus: number;
};

export type WebhookStatus = {
  label: string;
  configured: boolean;
  /** Scheme and host only. */
  target: string | null;
  signed: boolean;
  deliveries: WebhookDelivery[];
  mockReceiver: { available: boolean; mode: "accept" | "fail"; path: string; events: ReceivedEvent[] };
};

function parseReceived(raw: unknown): ReceivedEvent | null {
  if (!isObject(raw)) return null;
  const receivedAt = str(raw.received_at);
  if (!receivedAt) return null;
  return {
    receivedAt,
    eventId: str(raw.event_id),
    eventType: str(raw.event_type),
    recordId: str(raw.record_id),
    signature: str(raw.signature) ?? "",
    accepted: raw.accepted === true,
    httpStatus: num(raw.http_status) ?? 0,
  };
}

function parseReceiver(raw: unknown): WebhookStatus["mockReceiver"] {
  const r = isObject(raw) ? raw : {};
  return {
    available: r.available === true,
    mode: r.mode === "fail" ? "fail" : "accept",
    path: str(r.path) ?? "/api/v1/integrations/mock-receiver",
    events: parseList(r.events, parseReceived),
  };
}

export async function fetchWebhookStatus(): Promise<WebhookStatus> {
  const raw = await call("/api/v1/integrations/webhook");
  const r = isObject(raw) ? raw : {};
  return {
    label: str(r.label) ?? "Generic outbound webhook",
    configured: r.configured === true,
    target: str(r.target),
    signed: r.signed === true,
    deliveries: parseList(r.deliveries, parseDelivery),
    mockReceiver: parseReceiver(r.mock_receiver),
  };
}

export async function sendTestEvent(): Promise<WebhookDelivery | null> {
  return parseDelivery(await call("/api/v1/integrations/webhook/test", { method: "POST" }));
}

export async function retryDelivery(id: string): Promise<WebhookDelivery | null> {
  return parseDelivery(await call(`/api/v1/integrations/webhook/deliveries/${encodeURIComponent(id)}/retry`, { method: "POST" }));
}

export async function setMockReceiverMode(mode: "accept" | "fail"): Promise<void> {
  await call("/api/v1/integrations/mock-receiver/mode", { method: "PUT", body: JSON.stringify({ mode }) });
}
