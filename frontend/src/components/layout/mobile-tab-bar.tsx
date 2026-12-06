"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { bestMatch, mobileTabItems } from "@/lib/navigation";
import { cn } from "@/lib/utils";

/** Bottom navigation for small screens (< md): three clean primary destinations. */
export function MobileTabBar() {
  const pathname = usePathname();
  const activeHref = bestMatch(pathname, mobileTabItems)?.href;

  return (
    <nav
      aria-label="Primary navigation"
      className="fixed inset-x-0 bottom-0 z-30 border-t bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden"
    >
      <ul className="mx-auto grid h-tabbar max-w-md grid-cols-3">
        {mobileTabItems.map((route) => {
          const Icon = route.icon;
          const active = route.href === activeHref;

          return (
            <li key={route.href} className="flex">
              <Link
                href={route.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "group/tab flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-md text-[11px] font-medium text-muted-foreground transition-colors duration-150 focus-visible:-outline-offset-2",
                  "hover:text-foreground aria-[current=page]:text-primary",
                )}
              >
                <span
                  aria-hidden="true"
                  className="grid h-7 w-11 place-items-center rounded-full transition-colors duration-150 group-aria-[current=page]/tab:bg-accent"
                >
                  <Icon className="size-[18px]" strokeWidth={1.75} />
                </span>
                <span className="max-w-full truncate px-0.5">{route.shortTitle}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
