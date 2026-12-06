import Link from "next/link";
import { ArrowRight, ChevronRight, CircleCheck } from "lucide-react";

import { DashboardPanel } from "@/components/dashboard/dashboard-panel";
import { StockStatusBadge } from "@/components/inventory/stock-status-badge";
import { StatTile } from "@/components/shared/stat-tile";
import { StatusBadge } from "@/components/shared/status-badge";
import {
  LANGUAGE_LABELS,
  LANGUAGE_NATIVE_LABELS,
  type LanguageCode,
} from "@/lib/domain/common";
import type { DashboardSummary } from "@/lib/domain/dashboard";
import { DISPATCH_STATUS_LABELS } from "@/lib/domain/dispatches";
import { STOCK_STATUS_LABELS } from "@/lib/domain/inventory";
import { appRoutes, productHref } from "@/lib/navigation";
import { cn } from "@/lib/utils";

/*
 * Overview panels. Every number comes from the dashboard summary; the only arithmetic here is
 * turning counts into bar proportions for display.
 */

type Segment = { key: string; label: string; value: number; className: string };

/** A labelled proportion bar. The bar is decorative; the legend carries the numbers. */
function SegmentBar({ label, segments, emptyText }: { label: string; segments: Segment[]; emptyText: string }) {
  const total = segments.reduce((sum, s) => sum + s.value, 0);
  return (
    <div className="mt-5">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      {total === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">{emptyText}</p>
      ) : (
        <>
          <div aria-hidden="true" className="mt-2 flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-muted">
            {segments
              .filter((s) => s.value > 0)
              .map((s) => (
                <span key={s.key} className={cn("h-full", s.className)} style={{ flexGrow: s.value }} />
              ))}
          </div>
          <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {segments.map((s) => (
              <div key={s.key} data-segment={s.key} className="flex items-center gap-1.5">
                <dt className="flex items-center gap-1.5 text-muted-foreground">
                  <span aria-hidden="true" className={cn("size-2 rounded-full", s.className)} />
                  {s.label}
                </dt>
                <dd className="font-semibold tabular-nums">{s.value}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </div>
  );
}

export function DispatchOverview({ dispatches }: { dispatches: DashboardSummary["dispatches"] }) {
  return (
    <DashboardPanel
      id="dispatch-overview"
      title="Dispatches"
      description="What is moving today"
      link={{ href: appRoutes.dispatches.href, label: "View dispatches" }}
    >
      <div className="@container">
        <div className="grid grid-cols-2 gap-2 @md:grid-cols-4">
          <StatTile label="Active" value={dispatches.active} tone="neutral" />
          <StatTile label="Delayed" value={dispatches.delayed} tone={dispatches.delayed > 0 ? "critical" : "ok"} />
          <StatTile label="Due today" value={dispatches.dueToday} tone="neutral" />
          <StatTile label="Delivered today" value={dispatches.deliveredToday} tone="ok" />
        </div>
      </div>
      <SegmentBar
        label="Active dispatches by stage"
        emptyText="No active dispatches."
        segments={[
          { key: "scheduled", label: DISPATCH_STATUS_LABELS.scheduled, value: dispatches.activeByStatus.scheduled, className: "bg-muted-foreground/45" },
          { key: "packed", label: DISPATCH_STATUS_LABELS.packed, value: dispatches.activeByStatus.packed, className: "bg-primary/55" },
          { key: "in-transit", label: DISPATCH_STATUS_LABELS["in-transit"], value: dispatches.activeByStatus["in-transit"], className: "bg-primary" },
        ]}
      />
    </DashboardPanel>
  );
}

export function SupportOverview({
  tickets,
  escalations,
}: {
  tickets: DashboardSummary["tickets"];
  escalations: DashboardSummary["escalations"];
}) {
  return (
    <DashboardPanel id="support-overview" title="Support and escalations" description="Customer issues and supervisor decisions">
      <div className="@container">
        <div className="grid grid-cols-2 gap-2 @md:grid-cols-4">
          <StatTile label="Open tickets" value={tickets.open} tone="neutral" />
          <StatTile label="High or urgent" value={tickets.highPriority} tone={tickets.highPriority > 0 ? "warning" : "ok"} />
          <StatTile label="Unassigned" value={tickets.unassigned} tone={tickets.unassigned > 0 ? "warning" : "ok"} />
          <StatTile
            label="Pending escalations"
            value={escalations.unresolved}
            tone={escalations.highPriority > 0 ? "critical" : escalations.unresolved > 0 ? "warning" : "ok"}
          />
        </div>
      </div>
      <div className="mt-auto flex flex-wrap gap-x-5 gap-y-2 pt-4 text-sm font-medium">
        <ModuleLink href={appRoutes.tickets.href}>View support tickets</ModuleLink>
        <ModuleLink href={appRoutes.supervisor.href}>View escalations</ModuleLink>
      </div>
    </DashboardPanel>
  );
}

function ModuleLink({ href, children }: { href: string; children: string }) {
  return (
    <Link href={href} className="inline-flex items-center gap-1 rounded-sm text-primary hover:underline hover:underline-offset-4">
      {children}
      <ArrowRight aria-hidden="true" className="size-3.5" />
    </Link>
  );
}

export function InventoryOverview({ inventory }: { inventory: DashboardSummary["inventory"] }) {
  return (
    <DashboardPanel
      id="inventory-overview"
      title="Inventory"
      description={`${inventory.totalProducts} products tracked`}
      link={{ href: appRoutes.inventory.href, label: "View inventory" }}
    >
      <SegmentBar
        label="Stock health"
        emptyText="No products in the sample catalogue."
        segments={[
          { key: "in-stock", label: STOCK_STATUS_LABELS["in-stock"], value: inventory.inStock, className: "bg-success" },
          { key: "low", label: STOCK_STATUS_LABELS.low, value: inventory.lowStock, className: "bg-warning" },
          { key: "out-of-stock", label: STOCK_STATUS_LABELS["out-of-stock"], value: inventory.outOfStock, className: "bg-destructive" },
        ]}
      />
      <h3 className="mt-5 text-xs font-medium text-muted-foreground">Needs reordering</h3>
      {inventory.alerts.length === 0 ? (
        <p className="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
          <CircleCheck aria-hidden="true" className="size-4 text-success" />
          Every product is above its reorder level.
        </p>
      ) : (
        <ul className="-mx-2 mt-1 divide-y">
          {inventory.alerts.map((alert) => (
            <li key={alert.productId} data-inventory-alert={alert.productId}>
              <Link
                href={productHref(alert.productId)}
                className="group flex items-center justify-between gap-3 rounded-lg px-2 py-2.5 transition-colors duration-150 hover:bg-muted/60"
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{alert.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    <span className="font-mono">{alert.sku}</span> · {alert.availableQty} {alert.unit} available · reorder at{" "}
                    {alert.reorderLevel}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  <StockStatusBadge status={alert.status} />
                  <ChevronRight
                    aria-hidden="true"
                    className="size-4 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none"
                  />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </DashboardPanel>
  );
}

export function AssistantActivity({
  assistant,
  languages,
}: {
  assistant: DashboardSummary["assistant"];
  /** Workspace languages, in display order. Languages with no conversations show 0. */
  languages: readonly LanguageCode[];
}) {
  const countFor = (code: LanguageCode) => assistant.languagesToday.find((l) => l.language === code)?.sessions ?? 0;
  return (
    <DashboardPanel
      id="assistant-activity"
      title="Assistant activity"
      description="Recorded sample conversations today"
      link={{ href: appRoutes.assistant.href, label: "Open assistant" }}
    >
      <p className="flex items-baseline gap-2">
        <span data-assistant-today="" className="font-heading text-3xl font-semibold tracking-tight tabular-nums">
          {assistant.sessionsToday}
        </span>
        <span className="text-sm text-muted-foreground">
          {assistant.sessionsToday === 1 ? "conversation" : "conversations"} today
        </span>
      </p>
      {assistant.sessionsToday === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">No assistant conversations yet today.</p>
      ) : (
        <>
          <h3 className="mt-5 text-xs font-medium text-muted-foreground">By language</h3>
          <dl className="mt-2 space-y-2.5">
            {languages.map((code) => {
              const count = countFor(code);
              return (
                <div key={code} data-language={code} className="grid grid-cols-[minmax(0,7.5rem)_1fr] items-center gap-3">
                  <dt className="truncate text-sm">
                    {LANGUAGE_LABELS[code]}
                    {code !== "en-IN" && (
                      <span lang={code} className="ml-1.5 text-xs text-muted-foreground">
                        {LANGUAGE_NATIVE_LABELS[code]}
                      </span>
                    )}
                  </dt>
                  <dd className="flex items-center gap-3">
                    <span aria-hidden="true" className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                      <span
                        className="block h-full rounded-full bg-ai"
                        style={{ width: `${(count / assistant.sessionsToday) * 100}%` }}
                      />
                    </span>
                    <span className="w-4 text-right text-sm font-semibold tabular-nums">{count}</span>
                  </dd>
                </div>
              );
            })}
          </dl>
        </>
      )}
      <div className="mt-5">
        <StatusBadge tone={assistant.escalatedToday > 0 ? "warning" : "ok"}>
          {assistant.escalatedToday} escalated to a supervisor today
        </StatusBadge>
      </div>
    </DashboardPanel>
  );
}
