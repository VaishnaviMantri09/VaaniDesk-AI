import type { ReactNode } from "react";
import { Hammer, type LucideIcon } from "lucide-react";

type ModulePlaceholderProps = {
  icon: LucideIcon;
  title: string;
  description: string;
  children?: ReactNode;
};

/** Empty state for a module whose functionality has not been built yet. */
export function ModulePlaceholder({ icon: Icon, title, description, children }: ModulePlaceholderProps) {
  return (
    <div className="flex flex-col items-center rounded-xl border bg-card px-6 py-10 text-center shadow-xs sm:py-14">
      <span
        aria-hidden="true"
        className="grid size-11 place-items-center rounded-xl bg-accent text-primary ring-1 ring-primary/10"
      >
        <Icon className="size-5" strokeWidth={1.75} />
      </span>
      <h2 className="mt-5 font-heading text-base font-semibold tracking-tight">{title}</h2>
      <p className="mt-1.5 max-w-md text-sm text-pretty text-muted-foreground">{description}</p>
      <p className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
        <Hammer aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
        In development
      </p>
      {children}
    </div>
  );
}
