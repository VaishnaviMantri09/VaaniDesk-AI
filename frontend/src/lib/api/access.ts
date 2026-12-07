import { env } from "@/lib/env";

/*
 * The demo passcode (backend/app/api/deps.py). A local backend answers this computer only and
 * needs no passcode. A deployed backend (Cloud Run) answers anyone with the passcode the team
 * shares with judges: it is kept in this browser's localStorage and sent as a header on every
 * API call, and inside the live socket's subprotocol list (browsers cannot set WebSocket headers).
 */

export const PASSCODE_HEADER = "X-VaaniDesk-Passcode";
export const LIVE_SUBPROTOCOL = "vaanidesk";
const STORAGE_KEY = "vaanidesk.demoPasscode";

/** True when the backend runs on this computer (local development): no passcode is involved. */
export function isLocalBackend(apiBaseUrl: string = env.apiBaseUrl): boolean {
  try {
    const host = new URL(apiBaseUrl).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  } catch {
    return false;
  }
}

export function storedPasscode(): string | null {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) || null;
  } catch {
    return null; // Storage blocked (private mode, server render): behave as if none is saved.
  }
}

export function storePasscode(passcode: string): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, passcode);
  } catch {
    // Storage blocked: the passcode lasts only until the page reloads.
  }
}

/*
 * API calls wait until DemoAccessGate has let this browser in, because a deployed backend refuses
 * them without the passcode. The app itself renders straight away (behind the gate's screen), so
 * its pages are built and server-rendered exactly as with a local backend, which never waits.
 */
let releaseAccess: () => void = () => {};
const accessOpened = new Promise<void>((resolve) => {
  releaseAccess = resolve;
});

/** Lets waiting and future API calls go ahead. Called by DemoAccessGate. */
export function openAccess(): void {
  releaseAccess();
}

/** Resolves once API calls may be sent: at once for a local backend or on the server. */
export function accessReady(apiBaseUrl: string = env.apiBaseUrl): Promise<void> {
  return isLocalBackend(apiBaseUrl) || typeof window === "undefined" ? Promise.resolve() : accessOpened;
}

/** Adds the saved passcode (if any) to a request's headers. */
export function withPasscode(headers: Headers, passcode: string | null = storedPasscode()): Headers {
  if (passcode) headers.set(PASSCODE_HEADER, passcode);
  return headers;
}

/** Subprotocols for the live socket: none without a passcode, else `vaanidesk` + the passcode. */
export function liveSubprotocols(passcode: string | null = storedPasscode()): string[] {
  return passcode ? [LIVE_SUBPROTOCOL, `passcode.${base64Url(passcode)}`] : [];
}

function base64Url(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export type AccessCheck = "granted" | "passcode_required" | "rate_limited" | "unreachable";

/**
 * Asks the backend (GET /api/v1/access) whether this passcode lets the browser in. "rate_limited":
 * this browser sent too many wrong passcodes and must wait before trying again (HTTP 429).
 */
export async function checkAccess(passcode: string | null, fetchImpl: typeof fetch = fetch): Promise<AccessCheck> {
  try {
    const response = await fetchImpl(`${env.apiBaseUrl}/api/v1/access`, {
      headers: withPasscode(new Headers({ Accept: "application/json" }), passcode),
      cache: "no-store",
    });
    if (response.status === 429) return "rate_limited";
    if (!response.ok) return "unreachable";
    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null) return "unreachable";
    const { passcode_required: required, granted } = body as Record<string, unknown>;
    return granted === true || required === false ? "granted" : "passcode_required";
  } catch {
    return "unreachable";
  }
}
