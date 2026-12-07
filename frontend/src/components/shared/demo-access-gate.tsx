"use client";

import { type FormEvent, type ReactNode, useEffect, useId, useState } from "react";

import { BrandLogo } from "@/components/layout/brand-logo";
import { inputClass } from "@/components/shared/dialog-form";
import { Button } from "@/components/ui/button";
import { checkAccess, isLocalBackend, openAccess, storedPasscode, storePasscode } from "@/lib/api/access";
import { cn } from "@/lib/utils";

type GateState = "checking" | "open" | "locked";

const RATE_LIMITED = "Too many wrong passcodes. Wait 10 minutes, then try again.";

/**
 * Asks for the demo passcode before the app talks to a deployed backend (lib/api/access.ts).
 * The app renders underneath from the start (so pages are prerendered exactly as with a local
 * backend), inert and covered by this screen; its API calls wait until access opens. With a
 * local backend (development) nothing is checked. If the backend cannot be reached the app is
 * shown anyway: its own messages explain what failed.
 */
export function DemoAccessGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>(() => (isLocalBackend() ? "open" : "checking"));
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (state === "open") openAccess();
    if (state !== "checking") return;
    let cancelled = false;
    void checkAccess(storedPasscode()).then((result) => {
      if (cancelled) return;
      if (result === "rate_limited") setNotice(RATE_LIMITED);
      setState(result === "passcode_required" || result === "rate_limited" ? "locked" : "open");
    });
    return () => {
      cancelled = true;
    };
  }, [state]);

  const open = state === "open";
  return (
    <>
      {/* display: contents, so the wrapper changes no layout; inert blocks clicks, focus and
          screen readers until access opens. */}
      <div className="contents" inert={!open}>
        {children}
      </div>
      {state === "checking" ? (
        <div
          role="status"
          aria-busy="true"
          className="fixed inset-0 z-[100] flex items-center justify-center bg-background text-sm text-muted-foreground"
        >
          Connecting to VaaniDesk…
        </div>
      ) : null}
      {state === "locked" ? <PasscodeForm initialError={notice} onGranted={() => setState("open")} /> : null}
    </>
  );
}

function PasscodeForm({ initialError, onGranted }: { initialError: string | null; onGranted: () => void }) {
  const inputId = useId();
  const errorId = useId();
  const titleId = useId();
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState<string | null>(initialError);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = passcode.trim();
    if (value.length === 0) {
      setError("Enter the passcode.");
      return;
    }
    setBusy(true);
    setError(null);
    const result = await checkAccess(value);
    setBusy(false);
    if (result === "granted") {
      storePasscode(value);
      onGranted();
      return;
    }
    setError(
      result === "passcode_required"
        ? "That passcode is not right. Check it and try again."
        : result === "rate_limited"
          ? RATE_LIMITED
          : "The VaaniDesk backend could not be reached. Try again in a moment.",
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-background px-4 py-6"
    >
      <form onSubmit={submit} className="w-full max-w-sm rounded-xl border bg-card p-6 shadow-xs" noValidate>
        <BrandLogo />
        <h1 id={titleId} className="mt-6 text-lg font-semibold text-foreground">
          Enter the demo passcode
        </h1>
        <p className="mt-1 text-sm text-pretty text-muted-foreground">
          This VaaniDesk demo runs a live, billed Gemini backend, so it is protected with a passcode. The VaaniDesk team
          shares it with judges.
        </p>
        <label htmlFor={inputId} className="mt-5 block text-sm font-medium text-foreground">
          Passcode
        </label>
        <input
          id={inputId}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={passcode}
          onChange={(event) => setPasscode(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className={cn(inputClass, "mt-2 h-9")}
        />
        {error ? (
          <p id={errorId} role="alert" className="mt-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <Button type="submit" size="lg" className="mt-5 w-full" disabled={busy}>
          {busy ? "Checking…" : "Open VaaniDesk"}
        </Button>
      </form>
    </div>
  );
}
