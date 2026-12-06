import { cn } from "@/lib/utils";

/** Marks a heading or panel as describing simulated, tab-only activity. */
export function SimulatedTag({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border border-dashed border-input px-2 py-0.5 text-xs font-medium text-muted-foreground",
        className,
      )}
    >
      Simulated
    </span>
  );
}
