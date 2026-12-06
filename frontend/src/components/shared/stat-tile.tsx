import Link from "next/link";

import { cn } from "@/lib/utils";

/** A small labelled figure inside a panel; optionally a link to where it comes from. */
export function StatTile({
  label,
  value,
  hint,
  href,
  tone,
}: {
  label: string;
  value: number;
  hint?: string;
  href?: string;
  tone?: "critical" | "warning" | "ok" | "neutral";
}) {
  const body = (
    <>
      <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        {tone && (
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 rounded-full",
              tone === "critical" && "bg-destructive",
              tone === "warning" && "bg-warning",
              tone === "ok" && "bg-success",
              tone === "neutral" && "bg-muted-foreground",
            )}
          />
        )}
        {label}
      </span>
      <span className="mt-1 block font-heading text-2xl font-semibold tracking-tight tabular-nums">{value}</span>
      {hint && <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>}
    </>
  );
  const tileClass = "block min-w-0 rounded-lg border bg-background/60 px-3 py-2.5";
  return href ? (
    <Link href={href} className={cn(tileClass, "transition-colors duration-150 hover:border-primary/35 hover:bg-accent/40")}>
      {body}
    </Link>
  ) : (
    <div className={tileClass}>{body}</div>
  );
}
