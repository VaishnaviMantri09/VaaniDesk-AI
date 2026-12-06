import type { ReactNode } from "react";
import Link from "next/link";
import { BookOpen, ClipboardPenLine, Package, Truck } from "lucide-react";

import { assistantPromptHref, HomeAssistantCard } from "@/components/dashboard/home-assistant-card";
import { HomeRecentActivity } from "@/components/dashboard/home-recent-activity";
import type { WorkspaceActivityItem } from "@/lib/activity";
import type { TeamMember, Workspace } from "@/lib/domain/workspace";
import { appRoutes } from "@/lib/navigation";

export type DashboardViewProps = {
  workspace: Pick<Workspace, "name" | "city">;
  member: Pick<TeamMember, "name">;
  productNames: Record<string, string>;
  /** Shown when this tab has in-memory simulated changes. */
  notice?: ReactNode;
  /** Optional pre-supplied activity items (used in tests). */
  initialActivity?: readonly WorkspaceActivityItem[];
};

const QUICK_ACTIONS = [
  {
    id: "check-inventory",
    title: "Check inventory",
    description: "Search products and check available stock.",
    href: appRoutes.inventory.href,
    icon: Package,
  },
  {
    id: "record-update",
    title: "Record an update",
    description: "Log received stock or a field update.",
    href: assistantPromptHref("Received 20 coils of 2.5 copper wire, supplier delivery"),
    icon: ClipboardPenLine,
  },
  {
    id: "business-info",
    title: "Find business information",
    description: "Look up return policies and guidelines.",
    href: appRoutes.knowledge.href,
    icon: BookOpen,
  },
  {
    id: "track-dispatches",
    title: "Track dispatches",
    description: "Review and update outgoing shipments.",
    href: appRoutes.dispatches.href,
    icon: Truck,
  },
] as const;

/**
 * The simplified Home screen: concise welcome, prominent voice assistant card,
 * four quick actions, and honest recent activity.
 */
export function DashboardView({ workspace, member, productNames, notice, initialActivity }: DashboardViewProps) {
  const firstName = member.name.split(" ")[0] || member.name;

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-8">
      <header data-welcome="" className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-foreground sm:text-[1.75rem]">
            Welcome, {firstName}
          </h1>
          <p className="text-sm text-pretty text-muted-foreground sm:text-[15px]">
            VaaniDesk is your voice-first AI assistant for inventory, field updates, and business information.
          </p>
        </div>
        <p
          data-demo-mode=""
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border bg-card px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground"
        >
          <span className="text-foreground">{`${workspace.name}, ${workspace.city}`}</span>
          <span aria-hidden="true">·</span>
          <span>Demo mode</span>
        </p>
      </header>

      {notice}

      <HomeAssistantCard />

      <section aria-labelledby="quick-actions-heading" className="space-y-3">
        <h2 id="quick-actions-heading" className="font-heading text-base font-semibold tracking-tight text-foreground">
          Quick actions
        </h2>
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {QUICK_ACTIONS.map((action) => {
            const Icon = action.icon;
            return (
              <li key={action.id} className="min-w-0">
                <Link
                  href={action.href}
                  data-quick-action={action.id}
                  className="group flex h-full flex-col gap-2.5 rounded-xl border bg-card p-4 shadow-xs transition-colors hover:border-primary/35 hover:bg-accent/25"
                >
                  <span
                    aria-hidden="true"
                    className="grid size-9 place-items-center rounded-lg bg-accent text-primary"
                  >
                    <Icon className="size-[18px]" strokeWidth={1.75} />
                  </span>
                  <span className="space-y-1">
                    <span className="block text-sm font-semibold text-foreground">{action.title}</span>
                    <span className="block text-xs leading-relaxed text-muted-foreground">{action.description}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </section>

      <HomeRecentActivity productNames={productNames} initialItems={initialActivity} />
    </div>
  );
}
