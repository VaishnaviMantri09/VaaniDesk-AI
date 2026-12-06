"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Popover } from "@base-ui/react/popover";
import { ChevronDown } from "lucide-react";

import { UserAvatar } from "@/components/layout/user-profile";
import { TEAM_ROLE_LABELS, type TeamMember, type Workspace } from "@/lib/domain/workspace";
import { isActivePath, moreWorkspaceRoutes } from "@/lib/navigation";
import { cn } from "@/lib/utils";

type ProfileMenuProps = {
  workspace: Pick<Workspace, "name" | "initials">;
  member: Pick<TeamMember, "name" | "initials" | "role">;
};

/**
 * Compact profile menu in the top bar. Gives quick access to secondary workspace modules
 * without cluttering the sidebar navigation.
 */
export function ProfileMenu({ workspace, member }: ProfileMenuProps) {
  const pathname = usePathname();
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;

  const close = () => setOpenOn(null);

  return (
    <Popover.Root open={open} onOpenChange={(next) => setOpenOn(next ? pathname : null)}>
      <Popover.Trigger
        aria-label={`Account menu (${member.name})`}
        data-control="profile-menu"
        className="inline-flex h-9 items-center gap-2 rounded-full border border-border/80 bg-card pr-2.5 pl-1 text-sm text-foreground transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <UserAvatar initials={member.initials} className="size-7 text-[11px]" />
        <span className="hidden max-w-28 truncate text-xs font-medium sm:inline">{member.name.split(" ")[0]}</span>
        <ChevronDown
          aria-hidden="true"
          className={cn("size-3.5 text-muted-foreground transition-transform duration-150", open && "rotate-180")}
        />
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Positioner align="end" sideOffset={8} className="z-50">
          <Popover.Popup
            data-profile-popover=""
            className="w-64 rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-md outline-none transition-[opacity,transform] duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0"
          >
            <div className="px-2.5 py-2">
              <p className="truncate text-sm font-medium text-foreground">{member.name}</p>
              <p className="truncate text-xs text-muted-foreground">
                {TEAM_ROLE_LABELS[member.role]} · {workspace.name}
              </p>
            </div>

            <div className="my-1 border-t" />

            <p className="px-2.5 pt-1.5 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
              More tools
            </p>
            <ul className="space-y-0.5">
              {moreWorkspaceRoutes.map((route) => {
                const Icon = route.icon;
                const active = isActivePath(pathname, route.href);
                return (
                  <li key={route.href}>
                    <Link
                      href={route.href}
                      onClick={close}
                      className={cn(
                        "flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm transition-colors hover:bg-muted",
                        active && "bg-accent font-medium text-primary",
                      )}
                    >
                      <Icon aria-hidden="true" className="size-4 text-muted-foreground" strokeWidth={1.75} />
                      <span className="truncate">{route.title}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
