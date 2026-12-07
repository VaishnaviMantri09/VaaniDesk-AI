import { accessReady, withPasscode } from "@/lib/api/access";
import { env } from "@/lib/env";

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/** JSON fetch against the backend API. Throws ApiError on non-2xx responses. */
export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  await accessReady();
  const headers = withPasscode(new Headers(init?.headers));
  if (!headers.has("Accept")) headers.set("Accept", "application/json");

  const response = await fetch(`${env.apiBaseUrl}${path}`, { ...init, headers });
  if (!response.ok) {
    throw new ApiError(
      `${init?.method ?? "GET"} ${path} failed with status ${response.status}`,
      response.status,
    );
  }
  return (await response.json()) as T;
}
