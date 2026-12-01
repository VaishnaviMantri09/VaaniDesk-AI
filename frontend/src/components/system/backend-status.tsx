"use client";

import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ApiError } from "@/lib/api/client";
import { getBackendHealth, type HealthResponse } from "@/lib/api/health";
import { env } from "@/lib/env";

type Status =
  | { state: "checking" }
  | { state: "online"; health: HealthResponse }
  | { state: "offline"; message: string };

const badgeByState = {
  checking: { label: "Checking…", variant: "secondary" },
  online: { label: "Online", variant: "default" },
  offline: { label: "Unreachable", variant: "destructive" },
} as const;

/** Calls the backend health endpoint from the browser, verifying API URL and CORS config. */
export function BackendStatus() {
  const [status, setStatus] = useState<Status>({ state: "checking" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    getBackendHealth(controller.signal)
      .then((health) => setStatus({ state: "online", health }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setStatus({
          state: "offline",
          message:
            error instanceof ApiError
              ? error.message
              : "Could not reach the backend. Is it running, and is this origin allowed by CORS?",
        });
      });
    return () => controller.abort();
  }, [attempt]);

  function checkAgain() {
    setStatus({ state: "checking" });
    setAttempt((n) => n + 1);
  }

  const badge = badgeByState[status.state];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Backend API</CardTitle>
        <CardDescription className="break-all">{env.apiBaseUrl}</CardDescription>
        <CardAction>
          <Badge variant={badge.variant}>{badge.label}</Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {status.state === "online" && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-muted-foreground">Service</dt>
            <dd>{status.health.service}</dd>
            <dt className="text-muted-foreground">Version</dt>
            <dd>{status.health.version}</dd>
            <dt className="text-muted-foreground">Environment</dt>
            <dd>{status.health.environment}</dd>
          </dl>
        )}
        {status.state === "offline" && <p className="text-destructive">{status.message}</p>}
        <Button
          variant="outline"
          size="sm"
          onClick={checkAgain}
          disabled={status.state === "checking"}
        >
          Check again
        </Button>
      </CardContent>
    </Card>
  );
}
