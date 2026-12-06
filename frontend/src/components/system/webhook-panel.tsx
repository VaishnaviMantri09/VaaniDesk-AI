"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Send, Webhook } from "lucide-react";

import { StatusBadge } from "@/components/shared/status-badge";
import { WebhookBadge } from "@/components/shared/webhook-outcome";
import { Button } from "@/components/ui/button";
import {
  describeOperationError,
  fetchWebhookStatus,
  retryDelivery,
  sendTestEvent,
  setMockReceiverMode,
  type WebhookStatus,
} from "@/lib/api/operations";
import { formatDateTime } from "@/lib/format";

/**
 * The generic outbound webhook for dispatch and ticket events: configuration, a test event, recent
 * deliveries (with retry) and the local mock receiver. Explicitly not a CRM/ERP integration.
 */
export function WebhookPanel() {
  const [status, setStatus] = useState<WebhookStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(
    () =>
      fetchWebhookStatus().then(
        (next) => {
          setStatus(next);
          setProblem(null);
        },
        (error: unknown) => setProblem(describeOperationError(error)),
      ),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage(await action());
    } catch (error) {
      setMessage(describeOperationError(error));
    } finally {
      setBusy(false);
      void load();
    }
  };

  return (
    <section aria-labelledby="webhook-heading" data-webhook-panel="" className="rounded-xl border bg-card p-4 shadow-xs sm:p-5 md:col-span-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Webhook aria-hidden="true" className="size-4 text-muted-foreground" />
            <h3 id="webhook-heading" className="font-heading text-base font-semibold tracking-tight">
              Generic webhook (dispatch and ticket events)
            </h3>
          </div>
          <p className="mt-1 text-sm text-pretty text-muted-foreground">
            Sends dispatch.status_changed and ticket.created events as JSON to one configured URL. This is a generic webhook,
            not a connection to any named CRM or ERP. Records are always saved first; a failed delivery can be retried.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={busy}>
          <RefreshCw aria-hidden="true" />
          Refresh
        </Button>
      </div>

      {problem && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {problem}
        </p>
      )}

      {status && (
        <>
          <dl className="mt-4 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">Webhook</dt>
            <dd>
              {status.configured ? (
                <StatusBadge tone="ok">Configured · {status.target}</StatusBadge>
              ) : (
                <StatusBadge tone="neutral">Not configured</StatusBadge>
              )}
            </dd>
            <dt className="text-muted-foreground">Signing</dt>
            <dd>{status.signed ? "HMAC-SHA256 (X-VaaniDesk-Signature)" : "Off (no INTEGRATION_WEBHOOK_SECRET)"}</dd>
          </dl>
          {!status.configured && (
            <p className="mt-3 rounded-lg border border-dashed px-3 py-2.5 text-sm text-pretty text-muted-foreground">
              To try it locally, add{" "}
              <code className="font-mono text-xs text-foreground">INTEGRATION_WEBHOOK_URL=http://127.0.0.1:8000{status.mockReceiver.path}</code> to{" "}
              <code className="font-mono text-xs">backend/.env</code> and restart the backend. Until then, events are recorded as not
              sent.
            </p>
          )}

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              disabled={busy || !status.configured}
              onClick={() =>
                void run(async () => {
                  const d = await sendTestEvent();
                  return d ? `Test event ${d.id}: ${d.detail}` : "Test event sent.";
                })
              }
            >
              <Send aria-hidden="true" />
              Send test event
            </Button>
            {status.mockReceiver.available && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                data-mock-mode={status.mockReceiver.mode}
                onClick={() =>
                  void run(async () => {
                    const next = status.mockReceiver.mode === "accept" ? "fail" : "accept";
                    await setMockReceiverMode(next);
                    return next === "fail"
                      ? "Mock receiver now refuses events (HTTP 503), to demonstrate a failed delivery."
                      : "Mock receiver now accepts events.";
                  })
                }
              >
                Mock receiver: {status.mockReceiver.mode === "accept" ? "accepting · switch to fail" : "failing · switch to accept"}
              </Button>
            )}
          </div>
          {message && (
            <p role="status" className="mt-2 text-sm text-pretty">
              {message}
            </p>
          )}

          <h4 className="mt-5 text-xs font-medium text-muted-foreground">Recent deliveries</h4>
          {status.deliveries.length === 0 ? (
            <p className="mt-1.5 text-sm text-muted-foreground">No events yet. Save a dispatch status change or create a ticket.</p>
          ) : (
            <ul className="mt-1.5 divide-y rounded-lg border">
              {status.deliveries.slice(0, 10).map((d) => (
                <li key={d.id} data-delivery={d.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <p>
                      <span className="font-mono">{d.eventType}</span>
                      {d.recordId && <span className="text-muted-foreground"> · {d.recordId}</span>}
                      <span className="text-muted-foreground">
                        {" "}
                        · {d.id} · {d.attempts} {d.attempts === 1 ? "attempt" : "attempts"}
                        {d.httpStatus ? ` · HTTP ${d.httpStatus}` : ""}
                      </span>
                    </p>
                    <p className="text-xs text-pretty text-muted-foreground">{d.detail}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <WebhookBadge delivery={d} />
                    {status.configured && (d.status === "failed" || d.status === "not_configured") && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            const r = await retryDelivery(d.id);
                            return r ? `${r.id}: ${r.detail}` : "Retried.";
                          })
                        }
                      >
                        Retry
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}

          {status.mockReceiver.available && (
            <>
              <h4 className="mt-5 text-xs font-medium text-muted-foreground">Mock receiver inbox (local test endpoint, in memory)</h4>
              {status.mockReceiver.events.length === 0 ? (
                <p className="mt-1.5 text-sm text-muted-foreground">Nothing received yet.</p>
              ) : (
                <ul className="mt-1.5 divide-y rounded-lg border">
                  {status.mockReceiver.events.slice(0, 10).map((e, index) => (
                    <li key={`${e.receivedAt}-${index}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2 text-sm">
                      <span>
                        <span className="font-mono">{e.eventType ?? "unknown"}</span>
                        {e.recordId && <span className="text-muted-foreground"> · {e.recordId}</span>}
                        <span className="text-muted-foreground"> · signature {e.signature.replace("_", " ")}</span>
                      </span>
                      <span className="flex items-center gap-2 text-xs text-muted-foreground">
                        <time dateTime={e.receivedAt}>{formatDateTime(e.receivedAt)}</time>
                        <StatusBadge tone={e.accepted ? "ok" : "critical"}>
                          {e.accepted ? "Accepted" : `Refused · HTTP ${e.httpStatus}`}
                        </StatusBadge>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
