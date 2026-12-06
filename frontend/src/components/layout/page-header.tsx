import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

type PageHeaderProps = {
  title: string;
  /** Short context line above the title (e.g. the workspace). */
  eyebrow?: ReactNode;
  description?: string;
  /** Page-specific actions (buttons, filters). Wraps below the title on narrow screens. */
  actions?: ReactNode;
  className?: string;
};

/** The page's single h1, its summary and its action area. */
export function PageHeader({ title, eyebrow, description, actions, className }: PageHeaderProps) {
  return (
    <header
      className={cn(
        "flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between",
        className,
      )}
    >
      <div className="min-w-0 space-y-1.5">
        {eyebrow && <p className="text-sm font-medium text-muted-foreground">{eyebrow}</p>}
        <h1 className="font-heading text-2xl font-semibold tracking-tight text-balance sm:text-[1.75rem] sm:leading-9">
          {title}
        </h1>
        {description && (
          <p className="max-w-2xl text-sm text-pretty text-muted-foreground sm:text-[15px]">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
