import "server-only";

import type { Escalation } from "@/lib/domain/supervisor";

/*
 * FICTIONAL SAMPLE DATA. Designed picture at SAMPLE_NOW, locked by tests:
 *   unresolved (3): ESC-0031 pending (urgent), ESC-0032 acknowledged (high), ESC-0033 pending (medium)
 *   high or urgent and unresolved (2): ESC-0031, ESC-0032
 *   closed (2): ESC-0029 resolved, ESC-0030 dismissed
 */

export const escalations: Escalation[] = [
  {
    id: "ESC-0029",
    source: { kind: "ticket", id: "TKT-2051" },
    raisedBy: { kind: "member", id: "TM-07" },
    reason: "Free replacement for wrong-colour bulbs needs approval.",
    priority: "medium",
    supervisorId: "TM-02",
    status: "resolved",
    createdAt: "2026-11-28T10:00:00+05:30",
    updatedAt: "2026-11-28T17:30:00+05:30",
    closedAt: "2026-11-28T17:30:00+05:30",
    resolutionNote: "Approved a free replacement, sent with the customer's next delivery.",
  },
  {
    id: "ESC-0030",
    source: { kind: "assistant-session", id: "SES-0102" },
    raisedBy: { kind: "assistant" },
    reason: "The caller left before clarifying which order they meant.",
    priority: "low",
    supervisorId: "TM-02",
    status: "dismissed",
    createdAt: "2026-11-30T10:07:00+05:30",
    updatedAt: "2026-11-30T11:00:00+05:30",
    closedAt: "2026-11-30T11:00:00+05:30",
    resolutionNote: "No action needed; the team member followed up with the customer directly.",
  },
  {
    id: "ESC-0031",
    source: { kind: "dispatch", id: "DSP-1043" },
    raisedBy: { kind: "assistant" },
    reason: "Order delayed: 1.5 sq mm copper wire is out of stock and the contractor's site work is waiting.",
    priority: "urgent",
    supervisorId: "TM-02",
    status: "pending",
    createdAt: "2026-12-01T09:16:00+05:30",
    updatedAt: "2026-12-01T09:16:00+05:30",
    closedAt: null,
    resolutionNote: null,
  },
  {
    id: "ESC-0032",
    source: { kind: "ticket", id: "TKT-2041" },
    raisedBy: { kind: "member", id: "TM-06" },
    reason: "Urgent complaint from a contractor about a missed delivery.",
    priority: "high",
    supervisorId: "TM-02",
    status: "acknowledged",
    createdAt: "2026-12-01T09:42:00+05:30",
    updatedAt: "2026-12-01T10:05:00+05:30",
    closedAt: null,
    resolutionNote: null,
  },
  {
    id: "ESC-0033",
    source: { kind: "ticket", id: "TKT-2047" },
    raisedBy: { kind: "member", id: "TM-02" },
    reason: "Return requested outside the 7-day window needs the owner's approval.",
    priority: "medium",
    supervisorId: "TM-01",
    status: "pending",
    createdAt: "2026-12-01T09:25:00+05:30",
    updatedAt: "2026-12-01T09:25:00+05:30",
    closedAt: null,
    resolutionNote: null,
  },
];
