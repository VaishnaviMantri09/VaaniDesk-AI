import type { ReactNode } from "react";

import { AppSidebar } from "@/components/layout/app-sidebar";
import { AppTopbar } from "@/components/layout/app-topbar";
import { MobileTabBar } from "@/components/layout/mobile-tab-bar";
import { getCurrentMember, getWorkspace } from "@/lib/data/workspace";

/**
 * Product application frame.
 *   < md     topbar (menu drawer) + content + bottom tab bar
 *   md – lg  icon rail + topbar + content
 *   ≥ lg     full sidebar + topbar + content
 *
 * Server component: reads the workspace identity once from the data layer and passes it down
 * as plain props, so the client components (topbar, drawer) never import data modules.
 */
export async function AppShell({ children }: { children: ReactNode }) {
  const [workspace, member] = await Promise.all([getWorkspace(), getCurrentMember()]);

  return (
    <div className="flex min-h-dvh">
      {/* Off-screen until focused (not sr-only: Tailwind's not-sr-only would reset the padding). */}
      <a
        href="#main-content"
        className="fixed top-3 left-3 z-[60] -translate-y-[calc(100%+3rem)] rounded-md bg-card px-3 py-2 text-sm font-medium text-foreground shadow-md ring-1 ring-border focus:translate-y-0"
      >
        Skip to main content
      </a>

      <AppSidebar workspace={workspace} member={member} />

      <div className="flex min-w-0 flex-1 flex-col">
        <AppTopbar workspace={workspace} member={member} />
        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 pb-[calc(var(--spacing-tabbar)+env(safe-area-inset-bottom))] outline-none md:pb-0"
        >
          {children}
        </main>
      </div>

      <MobileTabBar />
    </div>
  );
}
