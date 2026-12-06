/** The live assistant's four kinds of task (see CAPABILITIES in the message composer). */
export type CapabilityId = "lookup" | "update" | "workflow" | "sop";

/**
 * Example requests, in phrasings the offline stand-in understands
 * (backend/app/services/live/offline.py; tested in backend/tests/test_live_offline.py).
 * A plain module (not a client component), so server-rendered pages such as the dashboard can
 * show the same phrases the assistant page sends.
 */
export const DEMO_TASKS = [
  { id: "stock", capability: "lookup", label: "Check stock", text: "stock of copper wire 2.5" },
  {
    id: "update",
    capability: "update",
    label: "Record a delivery",
    text: "received 20 coils of 2.5 copper wire, supplier delivery",
  },
  { id: "reorder", capability: "workflow", label: "Raise a reorder", text: "reorder 100 coils of 4 sq mm wire" },
  { id: "report", capability: "workflow", label: "Report out of stock", text: "report MCB 32 A out of stock" },
  { id: "policy", capability: "sop", label: "Ask about a policy", text: "What is the return window?" },
] as const satisfies readonly { id: string; capability: CapabilityId; label: string; text: string }[];

export type DemoTaskId = (typeof DEMO_TASKS)[number]["id"];
