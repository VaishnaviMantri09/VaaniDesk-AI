import { StatusBadge, type Tone } from "@/components/shared/status-badge";
import { WEBHOOK_STATUS_LABELS, type WebhookDelivery, type WebhookDeliveryStatus } from "@/lib/api/operations";
import { cn } from "@/lib/utils";

export const WEBHOOK_TONE: Record<WebhookDeliveryStatus, Tone> = {
  not_configured: "neutral",
  pending: "info",
  delivered: "ok",
  failed: "critical",
};

/** The generic webhook's delivery state as a badge. */
export function WebhookBadge({ delivery }: { delivery: WebhookDelivery | null }) {
  if (!delivery) return <StatusBadge tone="neutral">No webhook event</StatusBadge>;
  return (
    <StatusBadge tone={WEBHOOK_TONE[delivery.status]}>
      <span data-webhook-status={delivery.status}>{WEBHOOK_STATUS_LABELS[delivery.status]}</span>
    </StatusBadge>
  );
}

/** Badge plus the backend's plain-words detail. Labelled as a generic webhook, never a CRM/ERP. */
export function WebhookOutcome({ delivery, className }: { delivery: WebhookDelivery | null; className?: string }) {
  return (
    <div data-webhook-outcome="" className={cn("space-y-1 text-sm", className)}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">Generic webhook</span>
        <WebhookBadge delivery={delivery} />
      </div>
      {delivery?.detail && <p className="text-xs text-pretty text-muted-foreground">{delivery.detail}</p>}
    </div>
  );
}
