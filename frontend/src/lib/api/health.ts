import { apiFetch } from "@/lib/api/client";

/** Mirrors backend/app/schemas/health.py::HealthResponse. */
export type HealthResponse = {
  status: "ok";
  service: string;
  version: string;
  environment: string;
  uptime_seconds: number;
  timestamp: string;
};

export function getBackendHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return apiFetch<HealthResponse>("/api/v1/health", { signal, cache: "no-store" });
}
