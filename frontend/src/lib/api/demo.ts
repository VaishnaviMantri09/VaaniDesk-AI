import { apiFetch } from "@/lib/api/client";

/*
 * GET /api/v1/demo/records (backend/app/api/routes/demo.py): what the live assistant saved in the
 * local demo store (confirmed actions, handoffs, uploads), plus the honest status of every
 * integration. Conversations are not recorded, so there are no session transcripts here.
 * The backend answers this computer only. Responses are untrusted input: `parseDemoRecords`
 * keeps only well-formed items, so a malformed record is skipped rather than shown wrongly.
 */

export type IntegrationStatusKind = "real" | "local_demo" | "not_implemented" | "off";
export type IntegrationStatus = { id: string; label: string; status: IntegrationStatusKind; detail: string };

export type HandoffDeliveryStatus = "saved_locally" | "delivered" | "failed";

export type HandoffRecord = {
  id: string;
  reason: string;
  intent: string;
  urgency: "normal" | "urgent";
  pendingAction: string | null;
  summary: string;
  recordedAt: string;
  sessionId: string;
  delivery: { destination: "local_queue" | "webhook"; status: HandoffDeliveryStatus; detail: string };
};

/** A confirmed stock update, workflow run or handoff, in one shape for the list. */
export type SavedAction = {
  id: string;
  kind: "stock_update" | "workflow" | "handoff";
  title: string;
  summary: string;
  recordedAt: string;
  sessionId: string;
  confirmedVia: "voice" | "button" | null;
  /** The user's own words that confirmed it (spoken or typed), when confirmed by voice. */
  confirmationText: string | null;
  /** Where it went, in plain words. */
  destination: string;
};

export type DemoRecords = {
  storeFile: string;
  generatedAt: string;
  readable: boolean;
  problem: string | null;
  actions: SavedAction[];
  handoffs: HandoffRecord[];
  documents: { id: string; title: string; fileName: string; sectionHeadings: string[] }[];
  integrations: IntegrationStatus[];
};

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strings = (v: unknown): string[] => list(v).filter((x): x is string => typeof x === "string");
const via = (v: unknown): "voice" | "button" | null => (v === "voice" || v === "button" ? v : null);

function keep<T>(items: unknown, parse: (raw: Json) => T | null): T[] {
  return list(items).flatMap((raw) => {
    const parsed = isObject(raw) ? parse(raw) : null;
    return parsed === null ? [] : [parsed];
  });
}

const STATUSES: readonly IntegrationStatusKind[] = ["real", "local_demo", "not_implemented", "off"];
const DELIVERY: readonly HandoffDeliveryStatus[] = ["saved_locally", "delivered", "failed"];

export function handoffDestinationText(delivery: HandoffRecord["delivery"]): string {
  if (delivery.status === "delivered") return "Accepted by the configured handoff webhook";
  if (delivery.status === "failed") return "Webhook not reached or refused · saved locally only";
  return "Local demo handoff queue · nobody contacted";
}

function parseHandoff(raw: Json): HandoffRecord | null {
  const id = str(raw.id);
  const recordedAt = str(raw.recorded_at);
  const d = isObject(raw.delivery) ? raw.delivery : null;
  const status = DELIVERY.find((s) => s === d?.status);
  if (!id || !recordedAt || !d || !status) return null;
  return {
    id,
    reason: str(raw.reason) ?? "",
    intent: str(raw.intent) ?? "",
    urgency: raw.urgency === "urgent" ? "urgent" : "normal",
    pendingAction: str(raw.pending_action),
    summary: str(raw.summary) ?? "",
    recordedAt,
    sessionId: str(raw.session_id) ?? "",
    delivery: {
      destination: d.destination === "webhook" ? "webhook" : "local_queue",
      status,
      detail: str(d.detail) ?? "",
    },
  };
}

const ADJUSTMENT_WORDS: Record<string, string> = { received: "received", issued: "issued", correction: "counted" };

export function parseDemoRecords(raw: unknown): DemoRecords | null {
  if (!isObject(raw)) return null;
  const storeFile = str(raw.store_file);
  const generatedAt = str(raw.generated_at);
  if (storeFile === null || generatedAt === null) return null;

  const handoffs = keep(raw.handoffs, parseHandoff);
  const stock = keep(raw.stock_adjustments, (r): SavedAction | null => {
    const id = str(r.id);
    const recordedAt = str(r.recorded_at);
    const name = str(r.product_name);
    if (!id || !recordedAt || !name) return null;
    return {
      id,
      kind: "stock_update",
      title: "Stock update",
      summary: `${name}: ${ADJUSTMENT_WORDS[str(r.adjustment) ?? ""] ?? "changed"} ${num(r.quantity)}, stock ${num(r.previous_qty)} → ${num(r.resulting_qty)}${str(r.reason) ? ` (${str(r.reason)})` : ""}`,
      recordedAt,
      sessionId: str(r.session_id) ?? "",
      confirmedVia: via(r.confirmed_via),
      confirmationText: str(r.confirmation_text),
      destination: "Local demo store · applied on top of the sample catalogue",
    };
  });
  const workflows = keep(raw.workflow_runs, (r): SavedAction | null => {
    const id = str(r.id);
    const recordedAt = str(r.recorded_at);
    if (!id || !recordedAt) return null;
    return {
      id,
      kind: "workflow",
      title: r.workflow === "reorder_request" ? "Reorder request" : "Out-of-stock report",
      summary: str(r.summary) ?? "",
      recordedAt,
      sessionId: str(r.session_id) ?? "",
      confirmedVia: via(r.confirmed_via),
      confirmationText: str(r.confirmation_text),
      destination: "Local demo store · simulated, no supplier or person contacted",
    };
  });
  const handoffActions = list(raw.handoffs).flatMap((r) => {
    const h = isObject(r) ? parseHandoff(r) : null;
    if (!h || !isObject(r)) return [];
    const action: SavedAction = {
      id: h.id,
      kind: "handoff",
      title: "Handoff to a person",
      summary: h.summary,
      recordedAt: h.recordedAt,
      sessionId: h.sessionId,
      confirmedVia: via(r.confirmed_via),
      confirmationText: str(r.confirmation_text),
      destination: handoffDestinationText(h.delivery),
    };
    return [action];
  });
  const actions = [...stock, ...workflows, ...handoffActions].sort((a, b) => (a.recordedAt < b.recordedAt ? 1 : -1));

  return {
    storeFile,
    generatedAt,
    readable: raw.readable !== false,
    problem: str(raw.problem),
    actions,
    handoffs,
    documents: keep(raw.documents, (d) => {
      const id = str(d.id);
      const title = str(d.title);
      const fileName = str(d.file_name);
      return id && title && fileName ? { id, title, fileName, sectionHeadings: strings(d.section_headings) } : null;
    }),
    integrations: keep(raw.integrations, (i) => {
      const id = str(i.id);
      const label = str(i.label);
      const status = STATUSES.find((s) => s === i.status);
      return id && label && status ? { id, label, status, detail: str(i.detail) ?? "" } : null;
    }),
  };
}

export async function getDemoRecords(signal?: AbortSignal): Promise<DemoRecords> {
  const parsed = parseDemoRecords(await apiFetch<unknown>("/api/v1/demo/records", { signal, cache: "no-store" }));
  if (parsed === null) throw new Error("The backend sent records this page does not understand.");
  return parsed;
}
