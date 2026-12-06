import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createDispatch,
  createTicket,
  describeOperationError,
  fetchSavedDispatch,
  fetchSavedTicket,
  OperationError,
  parseDelivery,
  parseSavedDispatch,
  parseSavedDispatchChange,
  parseSavedTicket,
  saveDispatchChange,
} from "@/lib/api/operations";

const DELIVERY = {
  id: "WHD-0001",
  event_id: "evt_1",
  event_type: "ticket.created",
  record_id: "TKT-5001",
  status: "failed",
  attempts: 1,
  http_status: 503,
  detail: "The webhook endpoint answered HTTP 503.",
  created_at: "2026-12-06T17:00:00+05:30",
  last_attempt_at: "2026-12-06T17:00:01+05:30",
};

const CHANGE = {
  change: {
    id: "DSC-0001",
    sequence: 1,
    dispatch_id: "DSP-1045",
    order_ref: "SO-0423",
    previous_status: "packed",
    new_status: "in-transit",
    reason: null,
    effective_at: "2026-12-01T11:30:00+05:30",
    recorded_at: "2026-12-06T17:00:00.123456+05:30",
    source: "web",
    execution: "local-demo",
  },
  webhook: { ...DELIVERY, status: "not_configured", record_id: "DSC-0001" },
};

const TICKET = {
  ticket: {
    id: "TKT-5001",
    customer_id: "CUS-002",
    subject: "Wrong cable length",
    summary: "Received 90 m coils.",
    category: "product-quality",
    priority: "high",
    status: "open",
    channel: "phone",
    language: "mr-IN",
    assignee_id: "TM-06",
    dispatch_id: "DSP-1043",
    created_at: "2026-12-01T11:30:00+05:30",
    recorded_at: "2026-12-06T17:00:00+05:30",
    source: "web",
    execution: "local-demo",
  },
  webhook: DELIVERY,
};

function stubFetch(status: number, body: unknown) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("operations API parsing", () => {
  it("turns a saved dispatch change into a ledger entry marked saved", () => {
    const saved = parseSavedDispatchChange(CHANGE);
    expect(saved?.entry).toEqual({
      sequence: 1,
      dispatchId: "DSP-1045",
      previousStatus: "packed",
      newStatus: "in-transit",
      reason: null,
      effectiveAt: "2026-12-01T11:30:00+05:30",
      execution: "saved",
    });
    expect(saved?.webhook?.status).toBe("not_configured");
  });

  it("turns a saved ticket into a domain ticket with its dispatch as a related record", () => {
    const saved = parseSavedTicket(TICKET);
    expect(saved?.ticket).toMatchObject({ id: "TKT-5001", status: "open", assigneeId: "TM-06", related: [{ kind: "dispatch", id: "DSP-1043" }] });
    expect(saved?.webhook).toMatchObject({ status: "failed", httpStatus: 503 });
  });

  it("skips malformed records instead of showing them wrongly", () => {
    expect(parseSavedDispatchChange({ change: { ...CHANGE.change, new_status: "teleported" } })).toBeNull();
    expect(parseSavedTicket({ ticket: { ...TICKET.ticket, priority: "p0" } })).toBeNull();
    expect(parseDelivery({ id: "WHD-1", status: "sent" })).toBeNull();
  });
});

describe("operations API calls", () => {
  it("posts a dispatch change in the backend's field names", async () => {
    const fetchMock = stubFetch(201, CHANGE);
    const saved = await saveDispatchChange({ dispatchId: "DSP-1045", previousStatus: "packed", newStatus: "in-transit", reason: "" });
    expect(saved.id).toBe("DSC-0001");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/api\/v1\/dispatches\/changes$/);
    expect(JSON.parse(String(init.body))).toEqual({ dispatch_id: "DSP-1045", previous_status: "packed", new_status: "in-transit", reason: "" });
  });

  it("reports the backend's reasons when a write is refused", async () => {
    stubFetch(422, { detail: { reasons: ["Enter a subject."] } });
    const error = await createTicket({
      customerId: "CUS-002",
      subject: " ",
      summary: "x",
      category: "general",
      priority: "low",
      channel: "phone",
      language: "en-IN",
      assigneeId: null,
      dispatchId: null,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OperationError);
    expect(describeOperationError(error)).toBe("Enter a subject.");
  });

  it("explains an unreachable backend and treats a missing ticket or dispatch as null", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    const error = await saveDispatchChange({ dispatchId: "DSP-1045", previousStatus: "packed", newStatus: "in-transit", reason: "" }).catch((e: unknown) => e);
    expect(describeOperationError(error)).toContain("could not be reached, so nothing was saved");
    stubFetch(404, { detail: { reasons: ["No saved ticket TKT-9999."] } });
    expect(await fetchSavedTicket("TKT-9999")).toBeNull();
    stubFetch(404, { detail: { reasons: ["No saved dispatch DSP-9999."] } });
    expect(await fetchSavedDispatch("DSP-9999")).toBeNull();
  });

  it("parses and creates saved dispatches (Scope A)", async () => {
    const raw = {
      dispatch: {
        id: "DSP-5001",
        order_ref: "SO-5001",
        customer_id: "CUS-002",
        destination: { city: "Pune", state: "Maharashtra" },
        items: [{ product_id: "PRD-002", quantity: 10 }],
        status: "scheduled",
        assignee_id: "TM-04",
        created_at: "2026-12-01T11:30:00+05:30",
        scheduled_for: "2026-12-01T13:00:00+05:30",
        expected_by: "2026-12-01T18:00:00+05:30",
        dispatched_at: null,
        delivered_at: null,
        updated_at: "2026-12-01T11:30:00+05:30",
        recorded_at: "2026-12-06T17:00:00+05:30",
        source: "web",
        execution: "local-demo",
      },
      webhook: { ...DELIVERY, event_type: "dispatch.created", record_id: "DSP-5001", status: "not_configured" },
    };
    const parsed = parseSavedDispatch(raw);
    expect(parsed?.dispatch).toMatchObject({
      id: "DSP-5001",
      orderRef: "SO-5001",
      status: "scheduled",
      destination: { city: "Pune", state: "Maharashtra" },
      items: [{ productId: "PRD-002", quantity: 10 }],
    });
    expect(parseSavedDispatch({ dispatch: { ...raw.dispatch, items: [] } })).toBeNull();

    const fetchMock = stubFetch(201, raw);
    const created = await createDispatch({
      customerId: "CUS-002",
      items: [{ productId: "PRD-002", quantity: 10 }],
      assigneeId: "TM-04",
    });
    expect(created.dispatch.id).toBe("DSP-5001");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/api\/v1\/dispatches$/);
    expect(JSON.parse(String(init.body))).toMatchObject({
      customer_id: "CUS-002",
      items: [{ product_id: "PRD-002", quantity: 10 }],
      assignee_id: "TM-04",
    });
  });
});
