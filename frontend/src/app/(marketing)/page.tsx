import Link from "next/link";
import { ArrowRight, Mic, Package, Truck } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { appRoutes, liveAssistantHref } from "@/lib/navigation";
import { cn } from "@/lib/utils";

const highlights = [
  {
    title: "Voice-first assistant",
    description: "Check stock, log deliveries, or look up policies by speaking or typing.",
    href: liveAssistantHref,
    icon: Mic,
  },
  {
    title: "Simple inventory",
    description: "Search products, view stock status, and record updates in seconds.",
    href: appRoutes.inventory.href,
    icon: Package,
  },
  {
    title: "Dispatches & orders",
    description: "Plan, track, and confirm outgoing shipments alongside customer support.",
    href: appRoutes.dispatches.href,
    icon: Truck,
  },
] as const;

/** Minimal landing page explaining VaaniDesk in one glance with direct entry into the app. */
export default function HomePage() {
  return (
    <div className="mx-auto w-full max-w-4xl px-4 pt-16 pb-20 sm:px-6 sm:pt-24 lg:px-8">
      <section className="mx-auto max-w-2xl text-center">
        <h1 className="font-heading text-3xl font-semibold tracking-tight text-balance text-foreground sm:text-5xl sm:leading-[1.1]">
          Your voice-first AI assistant for business operations.
        </h1>
        <p className="mt-4 text-base text-pretty text-muted-foreground sm:text-lg">
          Check inventory, record field updates, and find business information by speaking or typing — no training required.
        </p>
        <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
          <Link href={appRoutes.dashboard.href} className={cn(buttonVariants({ size: "lg" }), "h-11 px-6")}>
            Open VaaniDesk
            <ArrowRight aria-hidden="true" strokeWidth={1.75} />
          </Link>
          <Link
            href={liveAssistantHref}
            className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-11 px-6")}
          >
            <Mic aria-hidden="true" strokeWidth={1.75} />
            Start talking
          </Link>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          Explore right away in demo mode with sample inventory — no setup needed.
        </p>
      </section>

      <section aria-labelledby="highlights-heading" className="mt-16 sm:mt-20">
        <h2 id="highlights-heading" className="sr-only">
          What you can do
        </h2>
        <ul className="grid gap-4 sm:grid-cols-3">
          {highlights.map((item) => {
            const Icon = item.icon;
            return (
              <li key={item.title}>
                <Link
                  href={item.href}
                  className="flex h-full flex-col gap-3 rounded-xl border bg-card p-5 shadow-xs transition-colors hover:border-primary/35 hover:bg-accent/20"
                >
                  <span
                    aria-hidden="true"
                    className="grid size-9 place-items-center rounded-lg bg-accent text-primary"
                  >
                    <Icon className="size-[18px]" strokeWidth={1.75} />
                  </span>
                  <span className="space-y-1">
                    <span className="block text-sm font-semibold text-foreground">{item.title}</span>
                    <span className="block text-sm text-muted-foreground">{item.description}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
