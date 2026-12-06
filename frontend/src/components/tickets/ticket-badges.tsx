import { StatusBadge, type Tone } from "@/components/shared/status-badge";
import { type Priority, PRIORITY_LABELS } from "@/lib/domain/common";
import { OVERDUE_TICKET_LABEL, TICKET_STATUS_LABELS, type TicketEscalation, type TicketStatus } from "@/lib/domain/tickets";
import { cn } from "@/lib/utils";

/** Open needs attention, work in progress is info, resolved is ok; waiting and closed are neutral. */
export const TICKET_STATUS_TONE: Record<TicketStatus, Tone> = {
  open: "warning",
  "in-progress": "info",
  "waiting-on-customer": "neutral",
  resolved: "ok",
  closed: "neutral",
};

const PRIORITY_TEXT: Record<Priority, string> = {
  urgent: "font-medium text-destructive",
  high: "font-medium text-warning",
  medium: "text-foreground",
  low: "text-muted-foreground",
};

/** Ticket status as a dot plus words, everywhere a ticket's status is shown in the tickets module. */
export function TicketStatusBadge({ status, className }: { status: TicketStatus; className?: string }) {
  return (
    <StatusBadge tone={TICKET_STATUS_TONE[status]} className={className}>
      {TICKET_STATUS_LABELS[status]}
    </StatusBadge>
  );
}

/** Concise priority label without decorative pill borders. */
export function PriorityBadge({ priority, className }: { priority: Priority; className?: string }) {
  return (
    <span className={cn("text-xs whitespace-nowrap", PRIORITY_TEXT[priority], className)}>
      {PRIORITY_LABELS[priority]}
    </span>
  );
}

/** Quiet inline indicator for escalations from a ticket still awaiting a supervisor decision. */
export function EscalatedBadge({ escalations, className }: { escalations: readonly TicketEscalation[]; className?: string }) {
  if (escalations.length === 0) return null;
  return (
    <span className={cn("text-xs font-medium whitespace-nowrap text-destructive", className)}>
      Escalated · {escalations.map((e) => e.id).join(", ")}
    </span>
  );
}

/** Quiet inline "Open > 24h" label for unresolved tickets open more than 24 hours. */
export function OverdueTicketBadge({ overdue, className }: { overdue: boolean; className?: string }) {
  if (!overdue) return null;
  return (
    <span className={cn("text-xs font-medium whitespace-nowrap text-destructive", className)}>
      {OVERDUE_TICKET_LABEL}
    </span>
  );
}
