import Link from "next/link";

import type { AppRoute } from "@/lib/navigation";
import { cn } from "@/lib/utils";

/**
 * `responsive`: icon rail with short labels at md, full row at lg (desktop sidebar).
 * `full`: always a full row (mobile drawer).
 */
export type NavLayout = "responsive" | "full";

type NavigationItemProps = {
  route: AppRoute;
  active: boolean;
  layout: NavLayout;
  onNavigate?: () => void;
};

/** A sidebar/drawer link on the navy surface. Active state: surface, indicator bar, icon colour and aria-current. */
export function NavigationItem({ route, active, layout, onNavigate }: NavigationItemProps) {
  const Icon = route.icon;
  const responsive = layout === "responsive";

  return (
    <Link
      href={route.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group/nav relative flex items-center rounded-md font-medium text-sidebar-foreground transition-colors duration-150 ease-standard",
        "hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground",
        "aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-sidebar-accent-foreground",
        responsive
          ? "flex-col justify-center gap-1 px-1 py-2 text-[11px] lg:h-9 lg:flex-row lg:justify-start lg:gap-3 lg:px-3 lg:py-0 lg:text-sm"
          : "h-11 gap-3 px-3 text-sm",
      )}
    >
      <span
        aria-hidden="true"
        className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-sidebar-primary opacity-0 group-aria-[current=page]/nav:opacity-100"
      />
      <Icon
        aria-hidden="true"
        strokeWidth={1.75}
        className={cn(
          "shrink-0 text-sidebar-muted-foreground transition-colors duration-150 group-hover/nav:text-sidebar-accent-foreground group-aria-[current=page]/nav:text-sidebar-primary",
          responsive ? "size-5 lg:size-4" : "size-[18px]",
        )}
      />
      {responsive ? (
        <>
          <span className="max-w-full truncate lg:hidden">{route.shortTitle}</span>
          <span className="hidden truncate lg:inline">{route.title}</span>
        </>
      ) : (
        <span className="truncate">{route.title}</span>
      )}
    </Link>
  );
}
