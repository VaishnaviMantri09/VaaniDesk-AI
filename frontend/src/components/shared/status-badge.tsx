import type { ReactNode } from "react";

import type { Priority } from "@/lib/domain/common";
import { cn } from "@/lib/utils";

/** Restrained status palette: colour marks the dot or icon; text always stays foreground. */
export type Tone = "critical" | "warning" | "ok" | "neutral" | "info" | "ai";

export const TONE_DOT: Record<Tone, string> = {
  critical: "bg-destructive",
  warning: "bg-warning",
  ok: "bg-success",
  neutral: "bg-muted-foreground",
  info: "bg-primary",
  ai: "bg-ai",
};

/** Icon tile colours (non-text graphics; each meets 3:1 against its tint). */
export const TONE_ICON: Record<Tone, string> = {
  critical: "bg-destructive/10 text-destructive",
  warning: "bg-warning/10 text-warning",
  ok: "bg-success/10 text-success",
  neutral: "bg-muted text-muted-foreground",
  info: "bg-accent text-primary",
  ai: "bg-ai/10 text-ai",
};

/** Priority as a status tone: urgent is critical, high is a warning, the rest neutral. */
export const PRIORITY_TONE: Record<Priority, Tone> = { urgent: "critical", high: "warning", medium: "neutral", low: "neutral" };

type StatusBadgeProps = { tone: Tone; children: ReactNode; className?: string };

/** Small status label: coloured dot plus text, so status never relies on colour alone. */
export function StatusBadge({ tone, children, className }: StatusBadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border bg-card px-2 py-0.5 text-xs font-medium whitespace-nowrap text-foreground",
        className,
      )}
    >
      <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[tone])} />
      {children}
    </span>
  );
}
