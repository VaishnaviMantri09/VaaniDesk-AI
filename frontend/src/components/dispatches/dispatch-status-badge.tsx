import { StatusBadge, type Tone } from "@/components/shared/status-badge";
import { DISPATCH_STATUS_LABELS, type DispatchStatus } from "@/lib/domain/dispatches";
import { formatDuration } from "@/lib/format";

/** Moving stages are info, delivered is ok, scheduled and cancelled are neutral. Delay is shown separately. */
export const DISPATCH_STATUS_TONE: Record<DispatchStatus, Tone> = {
  scheduled: "neutral",
  packed: "info",
  "in-transit": "info",
  delivered: "ok",
  cancelled: "neutral",
};

/** Dispatch status as a dot plus words, everywhere a dispatch's status is shown. */
export function DispatchStatusBadge({ status, className }: { status: DispatchStatus; className?: string }) {
  return (
    <StatusBadge tone={DISPATCH_STATUS_TONE[status]} className={className}>
      {DISPATCH_STATUS_LABELS[status]}
    </StatusBadge>
  );
}

/** "Delayed · 17 h 30 min": a still-active dispatch past its promised time. */
export function DelayBadge({ minutes, className }: { minutes: number; className?: string }) {
  return (
    <StatusBadge tone="critical" className={className}>
      Delayed · {formatDuration(minutes)}
    </StatusBadge>
  );
}
