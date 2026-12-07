import { isLocalBackend } from "@/lib/api/access";
import { getDemoRecords, type DemoRecords } from "@/lib/api/demo";
import {
  fetchDispatchChanges,
  fetchSavedTickets,
  fetchWebhookStatus,
  type SavedDispatchChange,
  type SavedTicket,
  type WebhookDelivery,
} from "@/lib/api/operations";
import { PRIORITY_LABELS } from "@/lib/domain/common";
import { DISPATCH_STATUS_LABELS } from "@/lib/domain/dispatches";
import { ADJUSTMENT_TYPE_LABELS, type StockAdjustment } from "@/lib/domain/inventory";
import {
  ESCALATION_STATUS_LABELS,
  type EscalationLedgerEntry,
  isEscalationDecisionEntry,
} from "@/lib/domain/supervisor";
import { TICKET_STATUS_LABELS, type TicketUpdate } from "@/lib/domain/tickets";
import { dispatchHref, escalationHref, productHref, ticketHref } from "@/lib/navigation";

export type ActivityStatus = "completed" | "pending" | "failed";

export type WorkspaceActivityItem = {
  id: string;
  title: string;
  summary: string;
  status: ActivityStatus;
  statusLabel: string;
  scopeLabel: string;
  recordedAt: string | null;
  href?: string;
  detail?: string;
  category: "assistant" | "inventory" | "operations" | "integration";
};

export type ActivitySnapshot = {
  items: WorkspaceActivityItem[];
  backendReachable: boolean;
  backendError: string | null;
  storeReadable: boolean;
  storeProblem: string | null;
};

export type InTabSimulationInputs = {
  stockLedger: readonly StockAdjustment[];
  productNames?: ReadonlyMap<string, string>;
  ticketUpdates?: readonly TicketUpdate[];
  escalationDecisions?: readonly EscalationLedgerEntry[];
};

function sortByNewest(a: WorkspaceActivityItem, b: WorkspaceActivityItem): number {
  if (a.recordedAt && b.recordedAt) {
    if (a.recordedAt !== b.recordedAt) return a.recordedAt < b.recordedAt ? 1 : -1;
  } else if (a.recordedAt) {
    return -1;
  } else if (b.recordedAt) {
    return 1;
  }
  return a.id.localeCompare(b.id);
}

/** Converts backend demo records, saved operational writes, and webhook deliveries into a unified chronological feed. */
export function buildBackendActivity(input: {
  demo: DemoRecords | null;
  dispatchChanges: readonly SavedDispatchChange[];
  savedTickets: readonly SavedTicket[];
  webhookDeliveries: readonly WebhookDelivery[];
}): WorkspaceActivityItem[] {
  const items: WorkspaceActivityItem[] = [];

  if (input.demo) {
    const handoffById = new Map(input.demo.handoffs.map((h) => [h.id, h]));

    for (const action of input.demo.actions) {
      if (action.kind === "handoff") {
        const handoff = handoffById.get(action.id);
        const deliveryStatus = handoff?.delivery.status ?? "saved_locally";
        const status: ActivityStatus = deliveryStatus === "failed" ? "failed" : "completed";
        const statusLabel =
          deliveryStatus === "delivered"
            ? "Completed"
            : deliveryStatus === "failed"
              ? "Failed"
              : "Completed";
        items.push({
          id: `handoff-${action.id}`,
          title: "Handoff requested",
          summary: action.summary || handoff?.intent || "Conversation handed off to a person.",
          status,
          statusLabel,
          scopeLabel:
            deliveryStatus === "delivered"
              ? "Sent to handoff webhook"
              : deliveryStatus === "failed"
                ? "Webhook failed · saved locally"
                : "Local demo queue",
          recordedAt: action.recordedAt,
          detail: handoff?.reason ? `Reason: ${handoff.reason}` : undefined,
          category: "assistant",
        });
      } else if (action.kind === "stock_update") {
        items.push({
          id: `stock-${action.id}`,
          title: "Inventory updated",
          summary: action.summary,
          status: "completed",
          statusLabel: "Completed",
          scopeLabel: "Local demo store",
          recordedAt: action.recordedAt,
          detail: action.confirmedVia
            ? `Confirmed via ${action.confirmedVia === "button" ? "button" : "voice or text"}`
            : undefined,
          category: "inventory",
        });
      } else {
        items.push({
          id: `workflow-${action.id}`,
          title: action.title,
          summary: action.summary,
          status: "completed",
          statusLabel: "Completed",
          scopeLabel: "Local demo store (simulated)",
          recordedAt: action.recordedAt,
          detail: action.confirmedVia
            ? `Confirmed via ${action.confirmedVia === "button" ? "button" : "voice or text"}`
            : undefined,
          category: "assistant",
        });
      }
    }
  }

  for (const change of input.dispatchChanges) {
    const from = DISPATCH_STATUS_LABELS[change.entry.previousStatus];
    const to = DISPATCH_STATUS_LABELS[change.entry.newStatus];
    items.push({
      id: `dispatch-${change.id}`,
      title: `Dispatch ${change.orderRef || change.entry.dispatchId} updated`,
      summary: `Status changed from ${from} to ${to}.${change.entry.reason ? ` ${change.entry.reason}` : ""}`,
      status: "completed",
      statusLabel: "Completed",
      scopeLabel: "Local demo store",
      recordedAt: change.recordedAt,
      href: dispatchHref(change.entry.dispatchId),
      category: "operations",
    });
  }

  for (const saved of input.savedTickets) {
    items.push({
      id: `ticket-${saved.ticket.id}`,
      title: "Support ticket created",
      summary: saved.ticket.subject,
      status: saved.ticket.status === "resolved" || saved.ticket.status === "closed" ? "completed" : "pending",
      statusLabel: saved.ticket.status === "resolved" || saved.ticket.status === "closed" ? "Completed" : "Pending",
      scopeLabel: "Local demo store",
      recordedAt: saved.recordedAt,
      href: ticketHref(saved.ticket.id),
      detail: saved.ticket.summary,
      category: "operations",
    });
  }

  for (const delivery of input.webhookDeliveries) {
    if (delivery.status === "not_configured") continue;
    const status: ActivityStatus =
      delivery.status === "delivered" ? "completed" : delivery.status === "pending" ? "pending" : "failed";
    const statusLabel = status === "completed" ? "Completed" : status === "pending" ? "Pending" : "Failed";
    items.push({
      id: `webhook-${delivery.id}`,
      title: status === "failed" ? "Webhook delivery failed" : status === "pending" ? "Webhook delivery pending" : "Webhook delivered",
      summary: delivery.detail || `Event ${delivery.eventType}${delivery.recordId ? ` (${delivery.recordId})` : ""}`,
      status,
      statusLabel,
      scopeLabel: "Configured webhook",
      recordedAt: delivery.lastAttemptAt ?? delivery.createdAt,
      category: "integration",
    });
  }

  return items.sort(sortByNewest);
}

/** Converts in-tab simulated changes (never sent to the backend) into clearly labelled activity items. */
export function buildSimulatedActivity(input: InTabSimulationInputs): WorkspaceActivityItem[] {
  const items: WorkspaceActivityItem[] = [];

  for (const adj of [...input.stockLedger].reverse()) {
    const productName = input.productNames?.get(adj.productId) ?? adj.productId;
    const verb = ADJUSTMENT_TYPE_LABELS[adj.type];
    items.push({
      id: `sim-stock-${adj.sequence}`,
      title: `Inventory adjusted · ${productName}`,
      summary: `${verb}: ${adj.previousQty} → ${adj.resultingQty} (${adj.reason})`,
      status: "completed",
      statusLabel: "Completed",
      scopeLabel: "This browser tab only (demo)",
      recordedAt: null,
      href: productHref(adj.productId),
      category: "inventory",
    });
  }

  for (const upd of [...(input.ticketUpdates ?? [])].reverse()) {
    if (upd.kind === "status") {
      const nextStatus = TICKET_STATUS_LABELS[upd.newStatus];
      const done = upd.newStatus === "resolved" || upd.newStatus === "closed";
      items.push({
        id: `sim-ticket-${upd.sequence}`,
        title: `Ticket ${upd.ticketId} updated`,
        summary: `Marked as ${nextStatus}.${upd.note ? ` ${upd.note}` : ""}`,
        status: done ? "completed" : "pending",
        statusLabel: done ? "Completed" : "Pending",
        scopeLabel: "This browser tab only (demo)",
        recordedAt: null,
        href: ticketHref(upd.ticketId),
        category: "operations",
      });
    } else if (upd.kind === "assignment") {
      items.push({
        id: `sim-ticket-${upd.sequence}`,
        title: `Ticket ${upd.ticketId} assigned`,
        summary: upd.note || "Updated ticket assignee.",
        status: "pending",
        statusLabel: "Pending",
        scopeLabel: "This browser tab only (demo)",
        recordedAt: null,
        href: ticketHref(upd.ticketId),
        category: "operations",
      });
    } else {
      items.push({
        id: `sim-ticket-${upd.sequence}`,
        title: `Internal note on ${upd.ticketId}`,
        summary: upd.note,
        status: "completed",
        statusLabel: "Completed",
        scopeLabel: "This browser tab only (demo)",
        recordedAt: null,
        href: ticketHref(upd.ticketId),
        category: "operations",
      });
    }
  }

  for (const dec of [...(input.escalationDecisions ?? [])].reverse()) {
    if (isEscalationDecisionEntry(dec)) {
      const done = dec.newStatus === "resolved" || dec.newStatus === "dismissed";
      items.push({
        id: `sim-esc-${dec.sequence}`,
        title: `Escalation ${dec.escalationId} ${ESCALATION_STATUS_LABELS[dec.newStatus].toLowerCase()}`,
        summary: dec.note || `Decision recorded as ${ESCALATION_STATUS_LABELS[dec.newStatus]}.`,
        status: done ? "completed" : "pending",
        statusLabel: done ? "Completed" : "Pending",
        scopeLabel: "This browser tab only (demo)",
        recordedAt: null,
        href: escalationHref(dec.escalationId),
        category: "operations",
      });
    } else if (dec.kind === "reassign") {
      items.push({
        id: `sim-esc-${dec.sequence}`,
        title: `Escalation ${dec.escalationId} reassigned`,
        summary: dec.note || "Updated assigned supervisor (in-tab session).",
        status: "pending",
        statusLabel: "Pending",
        scopeLabel: "This browser tab only (demo)",
        recordedAt: null,
        href: escalationHref(dec.escalationId),
        category: "operations",
      });
    } else if (dec.kind === "priority") {
      items.push({
        id: `sim-esc-${dec.sequence}`,
        title: `Escalation ${dec.escalationId} priority updated`,
        summary: `Priority changed to ${PRIORITY_LABELS[dec.newPriority]}.${dec.note ? ` ${dec.note}` : ""}`,
        status: "pending",
        statusLabel: "Pending",
        scopeLabel: "This browser tab only (demo)",
        recordedAt: null,
        href: escalationHref(dec.escalationId),
        category: "operations",
      });
    } else {
      items.push({
        id: `sim-esc-${dec.sequence}`,
        title: `Internal note on ${dec.escalationId}`,
        summary: dec.note,
        status: "completed",
        statusLabel: "Completed",
        scopeLabel: "This browser tab only (demo)",
        recordedAt: null,
        href: escalationHref(dec.escalationId),
        category: "operations",
      });
    }
  }

  return items;
}

/** Fetches all real backend-recorded actions. Gracefully handles an offline backend without fabricating data. */
export async function loadBackendActivity(signal?: AbortSignal): Promise<ActivitySnapshot> {
  const [demoResult, dispatchResult, ticketResult, webhookResult] = await Promise.allSettled([
    getDemoRecords(signal),
    fetchDispatchChanges(),
    fetchSavedTickets(),
    fetchWebhookStatus(),
  ]);

  const demo = demoResult.status === "fulfilled" ? demoResult.value : null;
  const dispatchChanges = dispatchResult.status === "fulfilled" ? dispatchResult.value : [];
  const savedTickets = ticketResult.status === "fulfilled" ? ticketResult.value : [];
  const webhookDeliveries = webhookResult.status === "fulfilled" ? webhookResult.value.deliveries : [];

  const anyReachable =
    demoResult.status === "fulfilled" ||
    dispatchResult.status === "fulfilled" ||
    ticketResult.status === "fulfilled" ||
    webhookResult.status === "fulfilled";

  return {
    items: buildBackendActivity({ demo, dispatchChanges, savedTickets, webhookDeliveries }),
    backendReachable: anyReachable,
    backendError: anyReachable
      ? null
      : isLocalBackend()
        ? "Could not connect to the VaaniDesk backend. Start the backend server to load saved actions."
        : "Could not connect to the VaaniDesk backend. Reload the page in a moment to load saved actions.",
    storeReadable: demo?.readable ?? true,
    storeProblem: demo?.problem ?? null,
  };
}
