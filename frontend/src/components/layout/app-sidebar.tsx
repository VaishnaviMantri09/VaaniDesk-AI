import Link from "next/link";

import { BrandLogo } from "@/components/layout/brand-logo";
import { SidebarNav } from "@/components/layout/sidebar-nav";
import { UserProfile } from "@/components/layout/user-profile";
import type { TeamMember, Workspace } from "@/lib/domain/workspace";
import { appRoutes } from "@/lib/navigation";

type AppSidebarProps = { workspace: Workspace; member: TeamMember };

/**
 * Restrained navy sidebar for md and up: icon rail at md (tablet), full sidebar at lg (desktop).
 * Contains primary and operations destinations.
 */
export function AppSidebar({ member }: AppSidebarProps) {
  return (
    <aside
      aria-label="Sidebar"
      className="sticky top-0 hidden h-dvh w-rail shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground [--ring:var(--sidebar-ring)] md:flex lg:w-sidebar"
    >
      <div className="flex h-topbar shrink-0 items-center justify-center px-3 lg:justify-start lg:px-5">
        <Link href={appRoutes.dashboard.href} className="rounded-md">
          <BrandLogo wordmarkClassName="sr-only text-sidebar-accent-foreground lg:not-sr-only" />
        </Link>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 py-4 lg:px-3">
        <SidebarNav layout="responsive" />
      </div>

      <div className="shrink-0 border-t border-sidebar-border p-3">
        <UserProfile layout="responsive" member={member} />
      </div>
    </aside>
  );
}
