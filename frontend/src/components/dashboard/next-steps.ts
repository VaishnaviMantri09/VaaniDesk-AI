import { AudioLines, CircleCheck, ClipboardList, type LucideIcon, PackageX, ShieldAlert, Truck, UserPlus } from "lucide-react";

import type { Tone } from "@/components/shared/status-badge";
import type { DashboardSummary } from "@/lib/domain/dashboard";
import { appRoutes, liveAssistantHref, productHref, recordHref } from "@/lib/navigation";

export type NextStep = {
  id: "decide-escalations" | "restock" | "plan-reorders" | "chase-late-dispatches" | "assign-tickets" | "all-clear" | "ask-assistant";
  title: string;
  detail: string;
  href: string;
  /** Link text for assistive technology and the visible call to action. */
  action: string;
  icon: LucideIcon;
  tone: Tone;
};

/** The most data-driven steps shown before the assistant step. */
export const MAX_DATA_STEPS = 3;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "A", "A and B", "A, B and 1 more". */
function listNames(names: readonly string[]): string {
  if (names.length <= 2) return names.join(" and ");
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

/**
 * What to do next, most pressing first, from the dashboard summary alone: decisions waiting on a
 * supervisor, stock-outs (or else stock running low), late dispatches, then tickets without an owner.
 * At most MAX_DATA_STEPS of those, then always the assistant. Nothing is invented: each step names
 * figures and records that are in the summary, and when nothing needs doing it says so.
 */
export function buildNextSteps(summary: DashboardSummary): NextStep[] {
  const { inventory, dispatches, tickets, escalations, attention } = summary;
  const steps: NextStep[] = [];

  if (escalations.unresolved > 0) {
    const first = attention.find((item) => item.reason === "escalation");
    steps.push({
      id: "decide-escalations",
      title: `Decide on ${plural(escalations.unresolved, "escalation", "escalations")}`,
      detail: first ? `Most urgent: ${first.label}` : "A supervisor decision is waiting.",
      href: escalations.unresolved === 1 && first ? recordHref(first.ref) : appRoutes.supervisor.href,
      action: escalations.unresolved === 1 ? "Open the escalation" : "Review escalations",
      icon: ShieldAlert,
      tone: escalations.highPriority > 0 ? "critical" : "warning",
    });
  }

  const outOfStock = inventory.alerts.filter((alert) => alert.status === "out-of-stock");
  if (outOfStock.length > 0) {
    steps.push({
      id: "restock",
      title: `Restock ${plural(outOfStock.length, "product", "products")} that ran out`,
      detail: listNames(outOfStock.map((alert) => alert.name)),
      href: outOfStock.length === 1 ? productHref(outOfStock[0].productId) : appRoutes.inventory.href,
      action: outOfStock.length === 1 ? "Open the product" : "Review stock",
      icon: PackageX,
      tone: "critical",
    });
  } else if (inventory.alerts.length > 0) {
    steps.push({
      id: "plan-reorders",
      title: `Plan reorders for ${plural(inventory.alerts.length, "product", "products")} running low`,
      detail: listNames(inventory.alerts.map((alert) => alert.name)),
      href: appRoutes.inventory.href,
      action: "Review stock",
      icon: ClipboardList,
      tone: "warning",
    });
  }

  if (dispatches.delayed > 0) {
    steps.push({
      id: "chase-late-dispatches",
      title: `Follow up ${plural(dispatches.delayed, "late dispatch", "late dispatches")}`,
      detail: "Past the promised delivery time and not delivered yet.",
      href: appRoutes.dispatches.href,
      action: "Review dispatches",
      icon: Truck,
      tone: "critical",
    });
  }

  if (tickets.unassigned > 0) {
    steps.push({
      id: "assign-tickets",
      title: `Give ${plural(tickets.unassigned, "ticket", "tickets")} an owner`,
      detail: "Open customer issues that nobody is working on yet.",
      href: appRoutes.tickets.href,
      action: "Review tickets",
      icon: UserPlus,
      tone: "warning",
    });
  }

  const shown = steps.slice(0, MAX_DATA_STEPS);
  if (shown.length === 0) {
    shown.push({
      id: "all-clear",
      title: "Nothing urgent right now",
      detail: "No escalations, stock alerts, late dispatches or unassigned tickets.",
      href: appRoutes.inventory.href,
      action: "Browse inventory",
      icon: CircleCheck,
      tone: "ok",
    });
  }
  shown.push({
    id: "ask-assistant",
    title: "Ask VaaniDesk",
    detail: "Check stock, record a delivery or raise a reorder, by voice or by typing.",
    href: liveAssistantHref,
    action: "Open the assistant",
    icon: AudioLines,
    tone: "ai",
  });
  return shown;
}
