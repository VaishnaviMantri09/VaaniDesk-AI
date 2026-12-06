"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Clock, XCircle } from "lucide-react";

import { useEscalationDecisions, useStockAdjustments, useTicketUpdates } from "@/components/simulation/simulation-session";
import { StatusBadge, type Tone } from "@/components/shared/status-badge";
import {
  buildSimulatedActivity,
  loadBackendActivity,
  type ActivityStatus,
  type WorkspaceActivityItem,
} from "@/lib/activity";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const STATUS_STYLE: Record<ActivityStatus, { tone: Tone; icon: typeof CheckCircle2 }> = {
  completed: { tone: "ok", icon: CheckCircle2 },
  pending: { tone: "warning", icon: Clock },
  failed: { tone: "critical", icon: XCircle },
};

type HomeRecentActivityProps = {
  productNames: Record<string, string>;
  /** Optional pre-supplied items (used in tests or server rendering). */
  initialItems?: readonly WorkspaceActivityItem[];
};

/**
 * Compact recent activity list for Home. Shows only real recorded actions from the local demo store
 * or this browser tab — never fabricated activity or static sample records pretending to be real.
 */
export function HomeRecentActivity({ productNames, initialItems }: HomeRecentActivityProps) {
  const { ledger: stockLedger } = useStockAdjustments();
  const { ledger: ticketUpdates } = useTicketUpdates();
  const { ledger: escalationDecisions } = useEscalationDecisions();

  const [backendItems, setBackendItems] = useState<WorkspaceActivityItem[]>(() =>
    initialItems ? [...initialItems] : [],
  );
  const [loaded, setLoaded] = useState(initialItems !== undefined);

  useEffect(() => {
    if (initialItems !== undefined) return;
    const controller = new AbortController();
    loadBackendActivity(controller.signal)
      .then((snapshot) => {
        if (!controller.signal.aborted) {
          setBackendItems(snapshot.items);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded(true);
      });
    return () => controller.abort();
  }, [initialItems]);

  const productNameMap = useMemo(() => new Map(Object.entries(productNames)), [productNames]);

  const items = useMemo(() => {
    const simulated = buildSimulatedActivity({
      stockLedger,
      productNames: productNameMap,
      ticketUpdates,
      escalationDecisions,
    });
    return [...simulated, ...backendItems].slice(0, 4);
  }, [stockLedger, productNameMap, ticketUpdates, escalationDecisions, backendItems]);

  return (
    <section aria-labelledby="recent-activity-heading" data-home-activity="" className="space-y-3">
      <div className="flex items-baseline justify-between gap-4">
        <h2 id="recent-activity-heading" className="font-heading text-base font-semibold tracking-tight text-foreground">
          Recent activity
        </h2>
      </div>

      <div className="rounded-xl border bg-card shadow-xs">
        {items.length === 0 ? (
          <div data-activity-empty="" className="px-5 py-8 text-center">
            <p className="text-sm font-medium text-foreground">
              {loaded ? "No recent activity yet" : "Loading recent activity…"}
            </p>
            {loaded && (
              <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground sm:text-sm">
                Actions you confirm with the assistant or record in your workspace will appear here.
              </p>
            )}
          </div>
        ) : (
          <ol className="divide-y">
            {items.map((item) => {
              const { tone, icon: StatusIcon } = STATUS_STYLE[item.status];
              const content = (
                <div className="flex items-start justify-between gap-3 px-4 py-3.5 sm:px-5">
                  <div className="flex min-w-0 items-start gap-3">
                    <StatusIcon
                      aria-hidden="true"
                      className={cn(
                        "mt-0.5 size-4 shrink-0",
                        item.status === "completed"
                          ? "text-success"
                          : item.status === "failed"
                            ? "text-destructive"
                            : "text-warning",
                      )}
                      strokeWidth={1.75}
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">{item.title}</p>
                      <p className="mt-0.5 text-xs text-pretty text-muted-foreground sm:text-sm">{item.summary}</p>
                      <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                        <span>{item.scopeLabel}</span>
                        {item.recordedAt && (
                          <>
                            <span aria-hidden="true">·</span>
                            <time dateTime={item.recordedAt} className="tabular-nums">
                              {formatDateTime(item.recordedAt)}
                            </time>
                          </>
                        )}
                      </p>
                    </div>
                  </div>
                  <StatusBadge tone={tone} className="shrink-0">
                    {item.statusLabel}
                  </StatusBadge>
                </div>
              );

              return (
                <li key={item.id} data-activity-item={item.id}>
                  {item.href ? (
                    <Link href={item.href} className="block transition-colors hover:bg-muted/40">
                      {content}
                    </Link>
                  ) : (
                    content
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </section>
  );
}
