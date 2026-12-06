import type { ComponentProps, ReactNode } from "react";
import { ChevronRight } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * A secondary set of figures, closed by default (progressive disclosure): the page shows its
 * headline figures, and the breakdown opens on request. Native <details>, so it works without
 * JavaScript and its contents stay in the page for search and assistive technology.
 */
export function Breakdown({
  summary,
  children,
  className,
  ...props
}: { summary: ReactNode; children: ReactNode } & Omit<ComponentProps<"details">, "children">) {
  return (
    <details className={cn("group/breakdown", className)} {...props}>
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-md py-1 text-sm font-medium text-primary outline-none select-none hover:underline hover:underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 transition-transform duration-150 group-open/breakdown:rotate-90 motion-reduce:transition-none"
        />
        {summary}
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}
