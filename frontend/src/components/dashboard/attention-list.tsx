import Link from "next/link";
import { ChevronRight, CircleCheck, Clock, type LucideIcon, PackageX, ShieldAlert, Ticket } from "lucide-react";

import { DashboardPanel } from "@/components/dashboard/dashboard-panel";
import { ShowMore } from "@/components/dashboard/dashboard-sections";
import { PRIORITY_TONE, StatusBadge, TONE_ICON } from "@/components/shared/status-badge";
import { PRIORITY_LABELS } from "@/lib/domain/common";
import type { AttentionItem, AttentionReason } from "@/lib/domain/dashboard";
import { DISPATCH_STATUS_LABELS } from "@/lib/domain/dispatches";
import { STOCK_STATUS_LABELS } from "@/lib/domain/inventory";
import { ESCALATION_STATUS_LABELS } from "@/lib/domain/supervisor";
import { TICKET_STATUS_LABELS } from "@/lib/domain/tickets";
import { formatDuration } from "@/lib/format";
import { RECORD_ROUTES, recordHref } from "@/lib/navigation";
import { cn } from "@/lib/utils";

const REASONS: Record<AttentionReason, { label: string; icon: LucideIcon }> = {
  escalation: { label: "Escalation", icon: ShieldAlert },
  "out-of-stock": { label: "Out of stock", icon: PackageX },
  "delayed-dispatch": { label: "Delayed dispatch", icon: Clock },
  "priority-ticket": { label: "Support ticket", icon: Ticket },
};

/** Records with their own page say so; the rest name the module page they open. */
const RECORD_PAGE_LABELS: Partial<Record<AttentionItem["ref"]["kind"], string>> = {
  product: "Open product details",
  dispatch: "Open dispatch details",
  ticket: "Open ticket details",
  escalation: "Open escalation details",
};

const STATUS_LABELS: Record<AttentionItem["status"], string> = {
  ...ESCALATION_STATUS_LABELS,
  ...DISPATCH_STATUS_LABELS,
  ...TICKET_STATUS_LABELS,
  "out-of-stock": STOCK_STATUS_LABELS["out-of-stock"],
};

/** How many items show before "Show N more". */
export const ATTENTION_VISIBLE = 5;

/**
 * The ranked list of what needs attention. Items render in exactly the order the domain
 * produced (summarizeDashboard); this component never sorts or filters them. The first
 * ATTENTION_VISIBLE show; the rest follow, in order, behind "Show N more".
 */
export function AttentionList({ items }: { items: readonly AttentionItem[] }) {
  const visible = items.slice(0, ATTENTION_VISIBLE);
  const rest = items.slice(ATTENTION_VISIBLE);
  return (
    <DashboardPanel
      id="needs-attention"
      title="Needs attention"
      aside={
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
          {items.length}
        </span>
      }
      description="Most urgent first: escalations, stock-outs, late dispatches, then high-priority tickets."
    >
      {items.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 py-10 text-center">
          <CircleCheck aria-hidden="true" className="size-8 text-success" strokeWidth={1.75} />
          <p className="text-sm font-medium">Nothing needs attention right now</p>
          <p className="max-w-xs text-sm text-muted-foreground">
            No pending escalations, stock-outs, delayed dispatches or high-priority tickets.
          </p>
        </div>
      ) : (
        <>
          <ol className="-mx-2 divide-y">
            {visible.map((item) => (
              <li key={`${item.ref.kind}-${item.ref.id}`}>
                <AttentionRow item={item} />
              </li>
            ))}
          </ol>
          {rest.length > 0 && (
            <ShowMore count={rest.length} noun={rest.length === 1 ? "item" : "items"}>
              <ol start={ATTENTION_VISIBLE + 1} className="-mx-2 divide-y border-t">
                {rest.map((item) => (
                  <li key={`${item.ref.kind}-${item.ref.id}`}>
                    <AttentionRow item={item} />
                  </li>
                ))}
              </ol>
            </ShowMore>
          )}
        </>
      )}
    </DashboardPanel>
  );
}

function AttentionRow({ item }: { item: AttentionItem }) {
  const reason = REASONS[item.reason];
  const Icon = reason.icon;
  const route = RECORD_ROUTES[item.ref.kind];
  const tone = PRIORITY_TONE[item.priority];

  return (
    <Link
      href={recordHref(item.ref)}
      data-attention={item.ref.id}
      className="group flex items-start gap-3 rounded-lg px-2 py-3 transition-colors duration-150 hover:bg-muted/60"
    >
      <span aria-hidden="true" className={cn("mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg", TONE_ICON[tone])}>
        <Icon className="size-4" strokeWidth={1.75} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{reason.label}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">{item.ref.id}</span>
            {/* An out-of-stock item's status repeats its reason, so it is said once. */}
            {STATUS_LABELS[item.status] !== reason.label && (
              <>
                <span aria-hidden="true">·</span>
                <span>{STATUS_LABELS[item.status]}</span>
              </>
            )}
          </span>
          <span className="mt-0.5 block text-sm font-medium text-pretty text-foreground">{item.label}</span>
          {item.context && <span className="mt-0.5 block text-xs text-muted-foreground">{item.context}</span>}
        </span>
        <span className="flex flex-wrap gap-1.5 sm:shrink-0 sm:flex-col sm:items-end">
          <StatusBadge tone={tone}>{PRIORITY_LABELS[item.priority]} priority</StatusBadge>
          {item.overdueMinutes !== null && (
            <StatusBadge tone="critical">{formatDuration(item.overdueMinutes)} overdue</StatusBadge>
          )}
        </span>
      </span>
      <span className="sr-only">. {RECORD_PAGE_LABELS[item.ref.kind] ?? `Open ${route.title}`}</span>
      <ChevronRight
        aria-hidden="true"
        className="mt-2 size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none sm:mt-0 sm:self-center"
      />
    </Link>
  );
}
