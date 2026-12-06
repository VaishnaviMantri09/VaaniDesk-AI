"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight } from "lucide-react";

import { BrandLogo } from "@/components/layout/brand-logo";
import { MobileNav } from "@/components/layout/mobile-nav";
import { ProfileMenu } from "@/components/layout/profile-menu";
import type { TeamMember, Workspace } from "@/lib/domain/workspace";
import { appRoutes, findRecordSegment, findRoute } from "@/lib/navigation";

type AppTopbarProps = {
  /** Plain, serializable records from the server (AppShell); this component never fetches. */
  workspace: Pick<Workspace, "name" | "initials">;
  member: Pick<TeamMember, "name" | "initials" | "role">;
};

/**
 * Minimal sticky top bar: mobile navigation drawer + brand mark/title on small screens,
 * workspace › page › record breadcrumb on desktop, and a compact profile menu on the right.
 */
export function AppTopbar({ workspace, member }: AppTopbarProps) {
  const pathname = usePathname();
  const route = findRoute(pathname);
  const recordId = findRecordSegment(pathname, route);
  const isHome = route?.href === appRoutes.dashboard.href;

  return (
    <header className="sticky top-0 z-30 flex h-topbar shrink-0 items-center justify-between gap-2 border-b bg-card/95 px-3 backdrop-blur-md sm:gap-3 sm:px-4 lg:px-8">
      <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
        {/* < md: Drawer trigger gives mobile users full access to Primary + Operations routes. */}
        <MobileNav workspace={workspace} member={member} />

        {/* < md: VaaniDesk logo on Home; brand mark + current section / record on subpages. */}
        <Link href={appRoutes.dashboard.href} className="shrink-0 rounded-md md:hidden">
          <BrandLogo wordmarkClassName={isHome ? undefined : "sr-only"} />
        </Link>
        {!isHome && route && (
          <nav aria-label="Mobile breadcrumb" className="min-w-0 md:hidden">
            <ol className="flex min-w-0 items-center gap-1 text-[14px] leading-tight">
              <li className="min-w-0">
                {recordId ? (
                  <Link
                    href={route.href}
                    className="block truncate font-medium text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {route.shortTitle}
                  </Link>
                ) : (
                  <span aria-current="page" className="block truncate font-heading font-semibold tracking-tight text-foreground">
                    {route.title}
                  </span>
                )}
              </li>
              {recordId && (
                <>
                  <li aria-hidden="true" className="shrink-0">
                    <ChevronRight className="size-3.5 text-muted-foreground/60" />
                  </li>
                  <li className="min-w-0">
                    <span aria-current="page" className="block truncate font-mono text-[13px] font-semibold text-foreground">
                      {recordId}
                    </span>
                  </li>
                </>
              )}
            </ol>
          </nav>
        )}

        {/* md+: clean workspace › page › record breadcrumb. */}
        <nav aria-label="Breadcrumb" className="hidden min-w-0 md:block">
          <ol className="flex min-w-0 items-center gap-1.5 text-sm">
            <li className="flex min-w-0 items-center gap-1.5">
              <Link
                href={appRoutes.dashboard.href}
                className="truncate rounded-sm text-muted-foreground transition-colors hover:text-foreground"
              >
                {workspace.name}
              </Link>
              {route && <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground/60" />}
            </li>
            {route && (
              <li className="flex min-w-0 items-center gap-1.5">
                {recordId ? (
                  <>
                    <Link
                      href={route.href}
                      className="truncate rounded-sm text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {route.title}
                    </Link>
                    <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground/60" />
                  </>
                ) : (
                  <span aria-current="page" className="block truncate font-medium text-foreground">
                    {route.title}
                  </span>
                )}
              </li>
            )}
            {recordId && (
              <li className="min-w-0">
                <span aria-current="page" data-breadcrumb-record={recordId} className="block truncate font-mono text-xs font-medium text-foreground sm:text-sm">
                  {recordId}
                </span>
              </li>
            )}
          </ol>
        </nav>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <ProfileMenu workspace={workspace} member={member} />
      </div>
    </header>
  );
}
