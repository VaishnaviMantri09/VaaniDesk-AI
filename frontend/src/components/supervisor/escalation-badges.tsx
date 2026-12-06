import { StatusBadge, type Tone } from "@/components/shared/status-badge";
import { ESCALATION_STATUS_LABELS, type EscalationStatus } from "@/lib/domain/supervisor";
import { cn } from "@/lib/utils";

/** Pending needs a decision, acknowledged is being looked at, resolved is done; dismissed is neutral. */
export const ESCALATION_STATUS_TONE: Record<EscalationStatus, Tone> = {
  pending: "critical",
  acknowledged: "warning",
  resolved: "ok",
  dismissed: "neutral",
};

/** Escalation status as a dot plus words, everywhere a status is shown in the supervisor area. */
export function EscalationStatusBadge({ status, className }: { status: EscalationStatus; className?: string }) {
  return (
    <StatusBadge tone={ESCALATION_STATUS_TONE[status]} className={className}>
      {ESCALATION_STATUS_LABELS[status]}
    </StatusBadge>
  );
}

/** "Simulated · sample pending": shown next to a status a decision in this tab changed. */
export function SampleEscalationStatus({
  status,
  sample,
  className,
}: {
  status: EscalationStatus;
  sample: EscalationStatus | undefined;
  className?: string;
}) {
  if (sample === undefined || sample === status) return null;
  return (
    <span className={cn("text-xs text-muted-foreground", className)}>
      Simulated · sample {ESCALATION_STATUS_LABELS[sample].toLowerCase()}
    </span>
  );
}
