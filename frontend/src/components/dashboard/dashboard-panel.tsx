import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { cn } from "@/lib/utils";

type DashboardPanelProps = {
  /** Used to label the section and to build unique heading IDs. */
  id: string;
  title: string;
  description?: string;
  /** Optional "view all" destination. */
  link?: { href: string; label: string };
  /** Extra content beside the title (e.g. a count). */
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
};

/** A titled dashboard section card with an optional "view all" link. */
export function DashboardPanel({ id, title, description, link, aside, className, children }: DashboardPanelProps) {
  const headingId = `${id}-heading`;
  return (
    <section
      aria-labelledby={headingId}
      data-panel={id}
      className={cn("flex min-w-0 flex-col rounded-xl border bg-card shadow-xs", className)}
    >
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-4 pt-4 sm:px-5 sm:pt-5">
        <div className="min-w-0">
          <h2 id={headingId} className="flex items-center gap-2 font-heading text-base font-semibold tracking-tight">
            {title}
            {aside}
          </h2>
          {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
        </div>
        {link && (
          <Link
            href={link.href}
            className="inline-flex shrink-0 items-center gap-1 rounded-sm text-sm font-medium text-primary hover:underline hover:underline-offset-4"
          >
            {link.label}
            <ArrowRight aria-hidden="true" className="size-3.5" />
          </Link>
        )}
      </header>
      <div className="flex min-w-0 flex-1 flex-col px-4 pt-4 pb-4 sm:px-5 sm:pb-5">{children}</div>
    </section>
  );
}
