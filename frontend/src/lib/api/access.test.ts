import { afterEach, describe, expect, it, vi } from "vitest";

import {
  accessReady,
  checkAccess,
  isLocalBackend,
  liveSubprotocols,
  openAccess,
  PASSCODE_HEADER,
  storedPasscode,
  storePasscode,
  withPasscode,
} from "@/lib/api/access";

function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, String(value)),
  };
}

function respond(status: number, body: unknown): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("isLocalBackend", () => {
  it.each([
    ["http://localhost:8000", true],
    ["http://127.0.0.1:8000", true],
    ["http://[::1]:8000", true],
    ["https://vaanidesk-api-abc-uc.a.run.app", false],
    ["not a url", false],
  ])("%s → %s", (url, expected) => {
    expect(isLocalBackend(url)).toBe(expected);
  });
});

describe("the saved passcode", () => {
  it("is absent when storage is unavailable (server render)", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(storedPasscode()).toBeNull();
    expect(() => storePasscode("x")).not.toThrow();
  });

  it("is saved, then added to request headers and live subprotocols", () => {
    vi.stubGlobal("localStorage", memoryStorage());
    expect(withPasscode(new Headers()).has(PASSCODE_HEADER)).toBe(false);
    expect(liveSubprotocols()).toEqual([]);

    storePasscode("vaani-3fa9c1");
    expect(storedPasscode()).toBe("vaani-3fa9c1");
    expect(withPasscode(new Headers()).get(PASSCODE_HEADER)).toBe("vaani-3fa9c1");
    expect(liveSubprotocols()).toEqual(["vaanidesk", "passcode.dmFhbmktM2ZhOWMx"]);
  });

  it("encodes any text as a valid subprotocol token (base64url, no padding)", () => {
    const [, token] = liveSubprotocols("पास कोड?/+");
    expect(token).toMatch(/^passcode\.[A-Za-z0-9_-]+$/);
    const encoded = token!.slice("passcode.".length).replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    expect(new TextDecoder().decode(bytes)).toBe("पास कोड?/+");
  });
});

describe("checkAccess", () => {
  it("sends the passcode and reads the backend's answer", async () => {
    const fetchImpl = respond(200, { passcode_required: true, granted: true });
    expect(await checkAccess("right", fetchImpl)).toBe("granted");
    const init = vi.mocked(fetchImpl).mock.calls[0]![1]!;
    expect(new Headers(init.headers).get(PASSCODE_HEADER)).toBe("right");
  });

  it("asks for the passcode when it is missing or wrong", async () => {
    expect(await checkAccess(null, respond(200, { passcode_required: true, granted: false }))).toBe("passcode_required");
  });

  it("reports too many wrong passcodes (HTTP 429) separately from an unreachable backend", async () => {
    expect(await checkAccess("guess", respond(429, { detail: "Too many wrong passcodes." }))).toBe("rate_limited");
  });

  it("lets a local backend in without a passcode", async () => {
    expect(await checkAccess(null, respond(200, { passcode_required: false, granted: true }))).toBe("granted");
  });

  it("reports an unreachable or misbehaving backend", async () => {
    const offline = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    expect(await checkAccess("x", offline)).toBe("unreachable");
    expect(await checkAccess("x", respond(500, {}))).toBe("unreachable");
    expect(await checkAccess("x", respond(200, "nope"))).toBe("unreachable");
  });
});

describe("accessReady", () => {
  it("never waits for a local backend", async () => {
    await expect(accessReady("http://localhost:8000")).resolves.toBeUndefined();
  });

  it("holds API calls to a deployed backend until the gate opens access", async () => {
    vi.stubGlobal("window", {});
    let ready = false;
    const waiting = accessReady("https://vaanidesk-api-abc-uc.a.run.app").then(() => {
      ready = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ready).toBe(false);
    openAccess();
    await waiting;
    expect(ready).toBe(true);
  });
});
