import type { ReactNode } from "react";
import Link from "next/link";
import {
  ArrowRight,
  AudioLines,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  type LucideIcon,
  PackageCheck,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Ticket,
  Truck,
} from "lucide-react";

import { DashboardPanel } from "@/components/dashboard/dashboard-panel";
import { buildNextSteps } from "@/components/dashboard/next-steps";
import { SampleDataBadge } from "@/components/shared/sample-data-badge";
import { type Tone, TONE_ICON } from "@/components/shared/status-badge";
import { buttonVariants } from "@/components/ui/button";
import { LANGUAGE_LABELS, type LanguageCode } from "@/lib/domain/common";
import { type ActivityItem, type ActivityKind, type DashboardSummary, recentActivity } from "@/lib/domain/dashboard";
import type { TeamMember, Workspace } from "@/lib/domain/workspace";
import { formatWhen } from "@/lib/format";
import { liveAssistantHref, recordHref } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { DEMO_TASKS, type DemoTaskId } from "@/lib/voice/live/examples";

/** Shown on the welcome card: one example per kind of question the assistant answers. */
const EXAMPLE_TASKS: readonly DemoTaskId[] = ["stock", "reorder", "policy"];

/** "Marathi, Hindi or English". */
function languageList(languages: readonly LanguageCode[]): string {
  const names = languages.map((code) => LANGUAGE_LABELS[code]);
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}

/**
 * The page's single h1: who and where, what VaaniDesk does in one sentence, one primary action
 * (the live assistant) and three things you can ask it. The examples are the phrases the assistant
 * page itself offers; here they are plain text, not buttons, because nothing is sent from this page.
 */
export function WelcomeHero({
  workspace,
  member,
  languages,
  asOf,
}: {
  workspace: Pick<Workspace, "name" | "city">;
  member: Pick<TeamMember, "name">;
  languages: readonly LanguageCode[];
  asOf: DashboardSummary["asOf"];
}) {
  const firstName = member.name.split(" ")[0] || member.name;
  const examples = EXAMPLE_TASKS.map((id) => DEMO_TASKS.find((task) => task.id === id)!);

  return (
    <header
      data-welcome=""
      className="relative overflow-hidden rounded-2xl border bg-card px-5 py-6 shadow-xs sm:px-7 sm:py-7"
    >
      {/* Decorative wash in the assistant colour. */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -top-24 -right-24 size-72 rounded-full bg-ai/[0.07] blur-3xl"
      />
      <div className="relative flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between lg:gap-10">
        <div className="min-w-0 max-w-2xl">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <p className="text-sm font-medium text-muted-foreground">
              {workspace.name} · {workspace.city}
            </p>
            <SampleDataBadge asOf={asOf} />
          </div>
          <h1 className="mt-2 font-heading text-2xl font-semibold tracking-tight text-balance sm:text-[1.75rem] sm:leading-9">
            Welcome back, {firstName}
          </h1>
          <p className="mt-2 text-[15px] text-pretty text-muted-foreground">
            VaaniDesk keeps your stock, dispatches and customer issues in one place. Ask it for what you need, by voice
            or by typing{languages.length > 0 ? `, in ${languageList(languages)}` : ""}.
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Link
              href={liveAssistantHref}
              data-primary-action=""
              className={cn(buttonVariants({ size: "lg" }), "h-11 bg-ai px-5 text-[15px] text-ai-foreground shadow-sm hover:bg-ai/90")}
            >
              <AudioLines aria-hidden="true" strokeWidth={1.75} />
              Ask VaaniDesk
            </Link>
            <p className="text-sm text-muted-foreground">Talk or type. Nothing changes until you confirm it.</p>
          </div>
        </div>

        <div className="min-w-0 lg:w-80 lg:shrink-0">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Try asking</p>
          <ul data-example-prompts="" className="mt-2 flex flex-wrap gap-2 lg:flex-col lg:items-start">
            {examples.map((task) => (
              <li
                key={task.id}
                className="max-w-full rounded-lg border border-ai/20 bg-ai/[0.05] px-3 py-1.5 text-sm text-foreground"
              >
                “{task.text}”
              </li>
            ))}
          </ul>
        </div>
      </div>
    </header>
  );
}

/** What to do next: a few concrete steps from the summary, then the assistant. */
export function NextStepsPanel({ summary }: { summary: DashboardSummary }) {
  const steps = buildNextSteps(summary);
  return (
    <DashboardPanel id="next-steps" title="Suggested next steps" description="Based on today's figures, most pressing first.">
      <ol className="-mx-2 divide-y">
        {steps.map((step) => {
          const Icon = step.icon;
          return (
            <li key={step.id}>
              <Link
                href={step.href}
                data-next-step={step.id}
                className="group flex items-start gap-3 rounded-lg px-2 py-3 transition-colors duration-150 hover:bg-muted/60"
              >
                <span aria-hidden="true" className={cn("mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg", TONE_ICON[step.tone])}>
                  <Icon className="size-4" strokeWidth={1.75} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-foreground">{step.title}</span>
                  <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{step.detail}</span>
                  <span className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary">
                    {step.action}
                    <ArrowRight
                      aria-hidden="true"
                      className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none"
                    />
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </DashboardPanel>
  );
}

const ACTIVITY: Record<ActivityKind, { label: string; icon: LucideIcon; tone: Tone }> = {
  "dispatch-delivered": { label: "Delivered", icon: PackageCheck, tone: "ok" },
  "dispatch-on-the-way": { label: "On the way", icon: Truck, tone: "info" },
  "ticket-opened": { label: "New ticket", icon: Ticket, tone: "neutral" },
  "ticket-resolved": { label: "Ticket resolved", icon: CircleCheck, tone: "ok" },
  "escalation-raised": { label: "Escalated", icon: ShieldAlert, tone: "warning" },
  "escalation-resolved": { label: "Escalation resolved", icon: ShieldCheck, tone: "ok" },
  "escalation-dismissed": { label: "Escalation dismissed", icon: ShieldX, tone: "neutral" },
};


function ActivityRow({ item, asOf }: { item: ActivityItem; asOf: DashboardSummary["asOf"] }) {
  const kind = ACTIVITY[item.kind];
  const Icon = kind.icon;
  return (
    <Link
      href={recordHref(item.ref)}
      data-activity={item.ref.id}
      data-activity-kind={item.kind}
      className="group flex items-start gap-3 rounded-lg px-2 py-2.5 transition-colors duration-150 hover:bg-muted/60"
    >
      <span aria-hidden="true" className={cn("mt-0.5 grid size-7 shrink-0 place-items-center rounded-md", TONE_ICON[kind.tone])}>
        <Icon className="size-3.5" strokeWidth={1.75} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-muted-foreground">
          <span>
            <span className="font-medium text-foreground">{kind.label}</span> · <span className="font-mono">{item.ref.id}</span>
          </span>
          <time dateTime={item.at} className="tabular-nums">
            {formatWhen(item.at, asOf)}
          </time>
        </span>
        <span className="mt-0.5 line-clamp-2 block text-sm text-pretty text-foreground">{item.label}</span>
        {item.context && <span className="mt-0.5 block truncate text-xs text-muted-foreground">{item.context}</span>}
      </span>
    </Link>
  );
}

/**
 * Progressive disclosure for the full breakdowns (dispatch stages, support figures, stock health and
 * reorder list, assistant activity by language). Closed by default; still in the page for search,
 * printing and assistive technology once opened.
 */
export function MoreDetail({ children }: { children: ReactNode }) {
  return (
    <details data-more-detail="" className="group/more rounded-xl border bg-card/60 shadow-xs">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3.5 text-sm outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:px-5 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="block font-heading text-base font-semibold tracking-tight text-foreground">More detail</span>
          <span className="block text-muted-foreground">
            Dispatch stages, support figures, stock health and assistant activity
          </span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className="size-5 shrink-0 text-muted-foreground transition-transform duration-150 group-open/more:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <div className="flex flex-col gap-4 border-t px-3 py-4 sm:px-4 lg:gap-6">{children}</div>
    </details>
  );
}

/** "Show N more" for a long list: the rest of the items, collapsed by default. */
export function ShowMore({ count, noun, children }: { count: number; noun: string; children: ReactNode }) {
  return (
    <details data-show-more="" className="group/more">
      <summary className="mt-1 flex cursor-pointer list-none items-center gap-1 rounded-md px-2 py-2 text-sm font-medium text-primary outline-none select-none hover:underline hover:underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 transition-transform duration-150 group-open/more:rotate-90 motion-reduce:transition-none"
        />
        <span className="group-open/more:hidden">
          Show {count} more {noun}
        </span>
        <span className="hidden group-open/more:inline">Show fewer</span>
      </summary>
      {children}
    </details>
  );
}
