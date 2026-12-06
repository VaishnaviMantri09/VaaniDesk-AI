import { describe, expect, it } from "vitest";

import { parseDemoRecords } from "@/lib/api/demo";

const TRANSCRIPT = [
  { turn: 1, role: "user", text: "Exhaust fan ka stock kitna hai?" },
  { turn: 1, role: "assistant", text: "12 pieces, low stock." },
];

// `sessions` and the handoff's `transcript` are what an older backend sent: they must be ignored.
const RAW = {
  store_file: "backend/.demo-data/store.json",
  generated_at: "2026-12-06T13:00:00+05:30",
  readable: true,
  problem: null,
  sessions: [
    {
      id: "LIVE-AB12CD34",
      mode: "gemini",
      started_at: "2026-12-06T12:50:00+05:30",
      ended_at: "2026-12-06T12:52:00+05:30",
      end_reason: "client_ended",
      transcript: [...TRANSCRIPT, { turn: 2, role: "robot", text: "dropped" }],
      tool_calls: [{ turn: 1, name: "check_product_stock", outcome: "found" }],
      metrics: { spoken_turns: 3, typed_turns: 0, audio_in_seconds: 6.4, audio_out_seconds: 9.25, tool_calls: 3, model_turns_completed: 3 },
      truncated: false,
    },
    { id: "BROKEN" },
  ],
  stock_adjustments: [],
  workflow_runs: [
    {
      id: "WF-0001",
      workflow: "reorder_request",
      summary: "Reorder request for 100 pieces of Exhaust fan 150 mm",
      recorded_at: "2026-12-06T12:51:00+05:30",
      session_id: "LIVE-AB12CD34",
      confirmed_via: "voice",
      confirmation_text: "Haan, kar do.",
    },
  ],
  handoffs: [
    {
      id: "HO-0001",
      reason: "refund outside policy",
      intent: "Refund for a damaged fan",
      urgency: "normal",
      pending_action: null,
      transcript: TRANSCRIPT,
      summary: "Handoff to a person: refund outside policy",
      recorded_at: "2026-12-06T12:51:30+05:30",
      session_id: "LIVE-AB12CD34",
      confirmed_via: "button",
      confirmation_text: null,
      delivery: { destination: "local_queue", status: "saved_locally", detail: "Saved in the local demo handoff queue. No supervisor or person was contacted." },
    },
  ],
  documents: [],
  audit: [],
  integrations: [
    { id: "gemini_live", label: "Gemini Live voice", status: "real", detail: "Real, billed Gemini Live sessions." },
    { id: "handoff", label: "Human handoff", status: "local_demo", detail: "Saved in the local demo handoff queue." },
    { id: "crm_erp", label: "CRM / ERP webhooks", status: "not_implemented", detail: "No CRM or ERP connection exists." },
    { id: "bogus", label: "Bogus", status: "magic", detail: "" },
  ],
};

describe("parseDemoRecords", () => {
  const records = parseDemoRecords(RAW)!;

  it("keeps well-formed records and skips malformed ones", () => {
    expect(records.integrations.map((i) => i.id)).toEqual(["gemini_live", "handoff", "crm_erp"]);
  });

  it("drops saved conversations an older backend may still send", () => {
    expect(Object.keys(records)).not.toContain("sessions");
    expect(Object.keys(records.handoffs[0])).not.toContain("transcript");
    expect(JSON.stringify(records)).not.toContain("Exhaust fan ka stock kitna hai?");
  });

  it("merges confirmed actions newest first, with where each went", () => {
    expect(records.actions.map((a) => [a.id, a.kind])).toEqual([
      ["HO-0001", "handoff"],
      ["WF-0001", "workflow"],
    ]);
    expect(records.actions[1].destination).toContain("simulated, no supplier or person contacted");
    expect(records.actions[0].destination).toBe("Local demo handoff queue · nobody contacted");
  });

  it("rejects a response without its identity fields", () => {
    expect(parseDemoRecords({})).toBeNull();
    expect(parseDemoRecords("nope")).toBeNull();
  });
});
