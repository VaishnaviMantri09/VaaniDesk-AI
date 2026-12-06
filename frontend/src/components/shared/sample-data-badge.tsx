import { Database } from "lucide-react";

import type { ISODateTime } from "@/lib/domain/common";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

type SampleDataBadgeProps = {
  /** The snapshot time the data describes (from getDataSnapshot). */
  asOf: ISODateTime;
  className?: string;
};

/** Marks a screen's data as fictional sample data and states the moment it describes. */
export function SampleDataBadge({ asOf, className }: SampleDataBadgeProps) {
  return (
    <p
      data-sample-data=""
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border border-dashed border-input bg-card px-2.5 py-1 text-xs text-muted-foreground",
        className,
      )}
    >
      <Database aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.75} />
      {/* One inline run with real spaces, so copied and assistive-tech text reads naturally. */}
      <span>
        <span className="font-medium text-foreground">Sample data</span>
        {" · as of "}
        <time dateTime={asOf}>{formatDateTime(asOf)}</time>
      </span>
    </p>
  );
}
