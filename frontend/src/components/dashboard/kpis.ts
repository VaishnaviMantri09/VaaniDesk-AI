import { type LucideIcon, PackageX, ShieldAlert, Ticket, Truck } from "lucide-react";

import type { Tone } from "@/components/shared/status-badge";
import type { DashboardSummary } from "@/lib/domain/dashboard";
import { type AppRoute, appRoutes } from "@/lib/navigation";

export type Kpi = {
  id: string;
  label: string;
  value: number;
  /** One line on what the number means, built from related summary figures. */
  explanation: string;
  tone: Tone;
  /** Status in words, so the card never relies on colour alone. */
  status: string;
  icon: LucideIcon;
  route: AppRoute;
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The four headline figures: stock, dispatches, support and decisions. Every value is read from
 * the dashboard summary (no calculation here); this function only chooses wording, tone and
 * destination. Late dispatches are the dispatch card's status; the full breakdowns (stages, stock
 * health, assistant activity) sit under "More detail" on the dashboard.
 */
export function buildKpis(summary: DashboardSummary): Kpi[] {
  const { inventory, dispatches, tickets, escalations } = summary;
  return [
    {
      id: "inventory-alerts",
      label: "Stock alerts",
      value: inventory.alerts.length,
      explanation: `${inventory.outOfStock} out of stock · ${inventory.lowStock} running low`,
      tone: inventory.outOfStock > 0 ? "critical" : inventory.alerts.length > 0 ? "warning" : "ok",
      status: inventory.outOfStock > 0 ? "Stock-outs" : inventory.alerts.length > 0 ? "Reorder soon" : "All stocked",
      icon: PackageX,
      route: appRoutes.inventory,
    },
    {
      id: "active-dispatches",
      label: "Dispatches in progress",
      value: dispatches.active,
      explanation: `${dispatches.dueToday} due today · ${dispatches.deliveredToday} delivered today`,
      tone: dispatches.delayed > 0 ? "critical" : "info",
      status: dispatches.delayed > 0 ? `${dispatches.delayed} running late` : "On schedule",
      icon: Truck,
      route: appRoutes.dispatches,
    },
    {
      id: "open-tickets",
      label: "Open support tickets",
      value: tickets.open,
      explanation: `${tickets.highPriority} high or urgent · ${tickets.unassigned} unassigned`,
      tone: tickets.highPriority > 0 ? "warning" : tickets.open > 0 ? "neutral" : "ok",
      status: tickets.unassigned > 0 ? `${plural(tickets.unassigned, "needs", "need")} an owner` : "All assigned",
      icon: Ticket,
      route: appRoutes.tickets,
    },
    {
      id: "pending-escalations",
      label: "Waiting for a decision",
      value: escalations.unresolved,
      explanation: `${plural(escalations.unresolved, "escalation", "escalations")} · ${escalations.highPriority} high or urgent`,
      tone: escalations.highPriority > 0 ? "critical" : escalations.unresolved > 0 ? "warning" : "ok",
      status: escalations.unresolved > 0 ? "Decision needed" : "None pending",
      icon: ShieldAlert,
      route: appRoutes.supervisor,
    },
  ];
}
