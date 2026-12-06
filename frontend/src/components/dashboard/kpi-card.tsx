import Link from "next/link";
import { ArrowRight } from "lucide-react";

import type { Kpi } from "@/components/dashboard/kpis";
import { StatusBadge, TONE_ICON } from "@/components/shared/status-badge";
import { cn } from "@/lib/utils";

/** A headline figure. The whole card is one link to the module that owns the figure. */
export function KpiCard({ kpi }: { kpi: Kpi }) {
  const Icon = kpi.icon;
  return (
    <Link
      href={kpi.route.href}
      data-kpi={kpi.id}
      className="group flex h-full flex-col rounded-xl border bg-card p-4 shadow-xs transition-[border-color,box-shadow] duration-150 hover:border-primary/35 hover:shadow-sm sm:p-5"
    >
      <span className="flex items-start justify-between gap-3">
        <span className="text-sm font-medium text-muted-foreground">{kpi.label}</span>
        <span aria-hidden="true" className={cn("grid size-8 shrink-0 place-items-center rounded-lg", TONE_ICON[kpi.tone])}>
          <Icon className="size-4" strokeWidth={1.75} />
        </span>
      </span>
      <span data-kpi-value="" className="mt-2 font-heading text-3xl font-semibold tracking-tight tabular-nums">
        {kpi.value}
      </span>
      <span className="mt-1 text-sm text-pretty text-muted-foreground">{kpi.explanation}</span>
      <span className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-4">
        <StatusBadge tone={kpi.tone}>{kpi.status}</StatusBadge>
        <span className="inline-flex items-center gap-1 text-xs font-medium text-primary">
          {kpi.route.shortTitle}
          <ArrowRight aria-hidden="true" className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none" />
        </span>
      </span>
    </Link>
  );
}
