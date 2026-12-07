"use client";

import { useEffect, useState } from "react";

import { StatusBadge, type Tone } from "@/components/shared/status-badge";
import { isLocalBackend } from "@/lib/api/access";
import { getDemoRecords, type IntegrationStatus, type IntegrationStatusKind } from "@/lib/api/demo";

const INTEGRATION_BADGE: Record<IntegrationStatusKind, { label: string; tone: Tone }> = {
  real: { label: "Connected", tone: "ok" },
  local_demo: { label: "Demo mode", tone: "info" },
  off: { label: "Off", tone: "neutral" },
  not_implemented: { label: "Not connected", tone: "neutral" },
};

/**
 * Shows an honest, plain-language overview of which capabilities are connected vs running in local demo mode.
 */
export function IntegrationsOverview() {
  const [items, setItems] = useState<IntegrationStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    getDemoRecords(controller.signal)
      .then((records) => {
        if (!controller.signal.aborted) {
          setItems(records.integrations);
          setError(null);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError(
            isLocalBackend()
              ? "Start the backend server to view live integration status."
              : "Could not reach the VaaniDesk backend. Reload the page in a moment to view live integration status.",
          );
        }
      });
    return () => controller.abort();
  }, []);

  if (error) {
    return (
      <p className="rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground shadow-xs">
        {error}
      </p>
    );
  }

  if (items === null) {
    return (
      <p className="rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground shadow-xs">
        Checking integration status…
      </p>
    );
  }

  return (
    <ul data-integrations-list="" className="divide-y overflow-hidden rounded-xl border bg-card shadow-xs">
      {items.map((item) => {
        const badge = INTEGRATION_BADGE[item.status];
        return (
          <li key={item.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3.5 sm:px-5">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-foreground">{item.label}</p>
              <p className="mt-0.5 text-xs text-pretty text-muted-foreground">{item.detail}</p>
            </div>
            <StatusBadge tone={badge.tone} className="shrink-0">
              {badge.label}
            </StatusBadge>
          </li>
        );
      })}
    </ul>
  );
}
