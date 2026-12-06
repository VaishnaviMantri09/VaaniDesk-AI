import type { RefObject } from "react";
import { Search, X } from "lucide-react";

import { Button } from "@/components/ui/button";

/** Filter select styling, matching the Inventory page. */
export const opsSelectClass =
  "h-11 min-w-0 rounded-lg border border-input bg-card px-3 text-sm text-foreground shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40";

/** Search input shared by the Operations pages, matching the Inventory page. */
export function OperationsSearchInput({
  id,
  label,
  value,
  placeholder,
  onChange,
  inputRef,
}: {
  id: string;
  label: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  return (
    <div className="relative min-w-0 flex-1">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <input
        ref={inputRef}
        id={id}
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        className="h-11 w-full rounded-lg border border-input bg-card pr-3.5 pl-10 text-sm text-foreground shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40"
      />
    </div>
  );
}

/** Clear button, shown only while a filter is active (as on the Inventory page). */
export function ClearFiltersButton({ onClick }: { onClick: () => void }) {
  return (
    <Button type="button" variant="outline" size="lg" onClick={onClick} className="h-11 shrink-0 px-3">
      <X aria-hidden="true" className="size-4" />
      Clear
    </Button>
  );
}

/** Result count for screen readers only; the list itself shows the results. */
export function OperationsResultBar({ shown, total, noun }: { shown: number; total: number; noun: string }) {
  return (
    <p role="status" data-result-count="" className="sr-only">
      Showing {shown} of {total} {noun}
    </p>
  );
}
