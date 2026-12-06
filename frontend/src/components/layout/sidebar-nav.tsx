"use client";

import { useId } from "react";
import { usePathname } from "next/navigation";

import { type NavLayout, NavigationItem } from "@/components/layout/navigation-item";
import { bestMatch, navigationGroups } from "@/lib/navigation";
import { cn } from "@/lib/utils";

type SidebarNavProps = {
  layout: NavLayout;
  /** Called when a link is chosen, e.g. to close the mobile drawer. */
  onNavigate?: () => void;
};

/** Grouped primary navigation for the navy surfaces (desktop sidebar and mobile drawer). */
export function SidebarNav({ layout, onNavigate }: SidebarNavProps) {
  const pathname = usePathname();
  const idPrefix = useId();
  const responsive = layout === "responsive";
  // One active item: the most specific match (the live assistant at /assistant/live is not also
  // "Sample conversations" at /assistant).
  const activeHref = bestMatch(pathname, navigationGroups.flatMap((g) => g.items))?.href;

  return (
    <nav aria-label="Main" className="flex flex-1 flex-col">
      {navigationGroups.map((group, index) => {
        const labelId = `${idPrefix}-group-${index}`;
        return (
          <div key={group.label ?? index} className={cn(index > 0 && (responsive ? "mt-3 lg:mt-5" : "mt-5"))}>
            {/* Hidden on the icon rail; aria-labelledby still names the list from a hidden element. */}
            {group.label && (
              <p
                id={labelId}
                className={cn(
                  "px-3 pb-1.5 text-[11px] font-medium tracking-wider text-sidebar-muted-foreground uppercase",
                  responsive && "hidden lg:block",
                )}
              >
                {group.label}
              </p>
            )}
            <ul aria-labelledby={group.label ? labelId : undefined} className="space-y-0.5">
              {group.items.map((route) => (
                <li key={route.href}>
                  <NavigationItem route={route} layout={layout} active={route.href === activeHref} onNavigate={onNavigate} />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}
