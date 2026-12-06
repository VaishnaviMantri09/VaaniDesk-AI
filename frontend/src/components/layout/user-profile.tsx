import type { NavLayout } from "@/components/layout/navigation-item";
import { TEAM_ROLE_LABELS, type TeamMember } from "@/lib/domain/workspace";
import { cn } from "@/lib/utils";

type UserAvatarProps = {
  initials: string;
  className?: string;
  /** When set, the avatar is announced as an image with this name; otherwise it is decorative. */
  label?: string;
};

export function UserAvatar({ initials, className, label }: UserAvatarProps) {
  return (
    <span
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      className={cn(
        "grid size-8 shrink-0 place-items-center rounded-full bg-primary text-xs font-semibold text-primary-foreground select-none",
        className,
      )}
    >
      {initials}
    </span>
  );
}

type UserProfileProps = {
  layout: NavLayout;
  member: Pick<TeamMember, "name" | "initials" | "role">;
};

/**
 * The (sample) signed-in user. Static by design: there is no authentication yet,
 * so there is no account menu or sign-out control.
 */
export function UserProfile({ layout, member }: UserProfileProps) {
  const responsive = layout === "responsive";

  return (
    <div className={cn("flex items-center gap-3 px-1", responsive && "justify-center lg:justify-start")}>
      <UserAvatar initials={member.initials} />
      <span className={cn("min-w-0 leading-tight", responsive && "sr-only lg:not-sr-only")}>
        <span className="block truncate text-sm font-medium text-sidebar-accent-foreground">
          {member.name}
        </span>
      </span>
    </div>
  );
}
