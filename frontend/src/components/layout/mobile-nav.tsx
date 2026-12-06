"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Dialog } from "@base-ui/react/dialog";
import { Menu, X } from "lucide-react";

import { BrandLogo } from "@/components/layout/brand-logo";
import { SidebarNav } from "@/components/layout/sidebar-nav";
import { UserProfile } from "@/components/layout/user-profile";
import { WorkspaceIdentity } from "@/components/layout/workspace-identity";
import { IconButton } from "@/components/shared/icon-button";
import type { TeamMember, Workspace } from "@/lib/domain/workspace";

/** Matches Tailwind's `md` breakpoint, where the sidebar replaces the drawer. */
const DESKTOP_QUERY = "(min-width: 48rem)";

type MobileNavProps = {
  workspace: Pick<Workspace, "name" | "initials">;
  member: Pick<TeamMember, "name" | "initials" | "role">;
};

/**
 * Full navigation drawer for small screens (< md). Base UI Dialog provides the focus
 * trap, Escape to close, scroll lock and focus return to the trigger.
 */
export function MobileNav({ workspace, member }: MobileNavProps) {
  const pathname = usePathname();
  // Remember which page the drawer was opened on: any navigation closes it automatically.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;

  // If the viewport grows past the breakpoint while open, close the (now hidden) drawer.
  useEffect(() => {
    const query = window.matchMedia(DESKTOP_QUERY);
    const onChange = () => {
      if (query.matches) setOpenOn(null);
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const close = () => setOpenOn(null);

  return (
    <Dialog.Root open={open} onOpenChange={(next) => setOpenOn(next ? pathname : null)}>
      <Dialog.Trigger
        render={
          <IconButton
            label="Open navigation menu"
            icon={Menu}
            size="icon-lg"
            className="-ml-1.5 md:hidden [&_svg:not([class*='size-'])]:size-5"
          />
        }
      />
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-sidebar/60 transition-opacity duration-200 ease-standard data-ending-style:opacity-0 data-starting-style:opacity-0 md:hidden" />
        <Dialog.Popup className="fixed inset-y-0 left-0 z-50 flex w-[min(20rem,calc(100vw-3rem))] flex-col bg-sidebar text-sidebar-foreground shadow-lg outline-none [--ring:var(--sidebar-ring)] transition-transform duration-200 ease-standard data-ending-style:-translate-x-full data-starting-style:-translate-x-full md:hidden">
          <Dialog.Title className="sr-only">Navigation menu</Dialog.Title>
          <div className="flex h-topbar shrink-0 items-center justify-between pr-2 pl-4">
            <BrandLogo wordmarkClassName="text-sidebar-accent-foreground" />
            <Dialog.Close
              render={
                <IconButton
                  label="Close navigation menu"
                  icon={X}
                  size="icon-lg"
                  className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                />
              }
            />
          </div>
          <div className="px-3 pb-2">
            <WorkspaceIdentity layout="full" workspace={workspace} />
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-3 py-3">
            <SidebarNav layout="full" onNavigate={close} />
          </div>
          <div className="shrink-0 border-t border-sidebar-border p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <UserProfile layout="full" member={member} />
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
