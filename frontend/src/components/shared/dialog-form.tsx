import { type ReactNode, type RefObject, useEffect, useId, useRef } from "react";
import { CircleAlert } from "lucide-react";

import { cn } from "@/lib/utils";

/*
 * Form pieces shared by the simulated-change dialogs (dispatch status, ticket updates, escalation
 * decisions). The Milestone 5 stock adjustment dialog keeps its own copies and is deliberately left
 * unchanged. Used only from client components.
 */

/** A field's error message, announced with an "Error:" prefix. Reference it from the field's aria-describedby. */
export function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="mt-1.5 flex items-start gap-1.5 text-sm font-medium text-destructive">
      <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>
        <span className="sr-only">Error: </span>
        {children}
      </span>
    </p>
  );
}

/** An aria-describedby value from the IDs that apply; undefined when none do. */
export const describedBy = (...ids: (string | false | undefined)[]) => ids.filter(Boolean).join(" ") || undefined;

/** Text inputs, selects and textareas in a dialog form, with the invalid state styled. */
export const inputClass =
  "w-full rounded-lg border border-input bg-card px-2.5 text-sm text-foreground shadow-xs aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/15";

/** "→" on screen, "to" for assistive technology, with real spaces so copied text reads naturally. */
export const Arrow = () => (
  <>
    {" "}
    <span aria-hidden="true" className="text-muted-foreground">
      →
    </span>
    <span className="sr-only">to</span>{" "}
  </>
);

/**
 * The first element matching `selector` that is actually rendered. Pages kept hidden by <Activity>
 * stay in the DOM, so a plain querySelector can find a copy the user cannot see or focus.
 */
export function firstVisible(selector: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>(selector)].find((el) => el.getClientRects().length > 0) ?? null;
}

/** Focus for a three-step flow: the step heading after each step change, or the first field with an error. */
export function useFlowFocus<F extends string>(stepKind: string, fields: Record<F, RefObject<HTMLElement | null>>) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** Field to focus once the next render has attached its error text. */
  const pending = useRef<F | null>(null);
  useEffect(() => {
    if (stepKind !== "choose") headingRef.current?.focus();
  }, [stepKind]);
  useEffect(() => {
    const field = pending.current;
    if (!field) return;
    pending.current = null;
    fields[field].current?.focus();
  });
  return {
    headingRef,
    focusNext: (field: F | null) => {
      pending.current = field;
    },
  };
}

/**
 * A note field: required (resolution note, reopening reason, reason for dismissing) or optional, with
 * a live count of the normalised length against the limit.
 */
export function NoteField({
  label,
  hint,
  required,
  value,
  error,
  onChange,
  inputRef,
  maxLength,
  normalize,
}: {
  label: string;
  hint: string;
  required: boolean;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  /** The limit the domain enforces, in normalised characters. */
  maxLength: number;
  /** The domain's normalisation (trim, collapse whitespace): the count matches what is checked. */
  normalize: (value: string) => string;
}) {
  const id = `${useId()}-note`;
  const length = normalize(value).length;
  return (
    <div className="mt-5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <p id={`${id}-hint`} className="mt-0.5 text-xs text-muted-foreground">
        {hint}
      </p>
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
      <textarea
        ref={inputRef}
        id={id}
        rows={2}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-required={required ? true : undefined}
        aria-describedby={describedBy(`${id}-hint`, error && `${id}-error`)}
        data-note-field=""
        className={cn(inputClass, "mt-2 block min-h-16 resize-y py-2")}
      />
      <p
        aria-hidden="true"
        className={cn("mt-1 text-right text-xs tabular-nums", length > maxLength ? "font-medium text-destructive" : "text-muted-foreground")}
      >
        {length}/{maxLength}
      </p>
    </div>
  );
}
