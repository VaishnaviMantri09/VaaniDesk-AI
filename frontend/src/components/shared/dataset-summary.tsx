type DatasetSummaryProps = {
  /** Figures derived from the data layer; never hardcoded. */
  items: { label: string; value: number }[];
};

/** One-line summary of the sample records behind a module, shown until its full UI exists. */
export function DatasetSummary({ items }: DatasetSummaryProps) {
  return (
    <div data-dataset-summary="" className="mt-6 w-full max-w-2xl border-t pt-5">
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Sample dataset</p>
      <dl className="mt-2 flex flex-wrap justify-center gap-x-5 gap-y-1.5 text-sm">
        {items.map((item) => (
          <div key={item.label} className="flex items-baseline gap-1.5">
            <dt className="text-muted-foreground">{item.label}</dt>
            <dd className="font-semibold text-foreground tabular-nums">{item.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
