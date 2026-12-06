import type { NavLayout } from "@/components/layout/navigation-item";
import type { Workspace } from "@/lib/domain/workspace";
import { cn } from "@/lib/utils";

type WorkspaceIdentityProps = {
  layout: NavLayout;
  workspace: Pick<Workspace, "name" | "initials">;
};

/**
 * Shows the current (sample) workspace. Deliberately static: there is one workspace,
 * so nothing here suggests switching is possible.
 */
export function WorkspaceIdentity({ layout, workspace }: WorkspaceIdentityProps) {
  const responsive = layout === "responsive";

  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-lg p-2",
        responsive
          ? "justify-center lg:justify-start lg:bg-white/[0.04] lg:ring-1 lg:ring-sidebar-border"
          : "bg-white/[0.04] ring-1 ring-sidebar-border",
      )}
    >
      <span
        aria-hidden="true"
        className="grid size-8 shrink-0 place-items-center rounded-md bg-sidebar-accent-foreground text-xs font-semibold text-sidebar"
      >
        {workspace.initials}
      </span>
      <span className={cn("min-w-0 leading-tight", responsive && "sr-only lg:not-sr-only")}>
        <span className="sr-only">Workspace: </span>
        <span className="block truncate text-sm font-medium text-sidebar-accent-foreground">
          {workspace.name}
        </span>
        <span className="mt-0.5 block truncate text-xs text-sidebar-muted-foreground">
          Sample workspace
        </span>
      </span>
    </div>
  );
}
