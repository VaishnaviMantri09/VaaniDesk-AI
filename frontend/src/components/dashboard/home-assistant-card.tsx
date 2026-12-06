"use client";

import { useId, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ArrowRight, Mic, MicOff, SendHorizontal } from "lucide-react";

import { Button, buttonVariants } from "@/components/ui/button";
import { liveAssistantHref } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { detectLiveSupport, type LiveSupport } from "@/lib/voice/live/microphone";

export const HOME_EXAMPLE_COMMANDS = [
  {
    id: "stock",
    text: "How many ceiling fans do we have?",
  },
  {
    id: "update",
    text: "Received 20 coils of 2.5 copper wire, supplier delivery",
  },
  {
    id: "policy",
    text: "What is the return window?",
  },
] as const;

const subscribeNever = () => () => {};
let cachedSupport: LiveSupport | null = null;
const clientSupport = () =>
  (cachedSupport ??= detectLiveSupport(window as unknown as Parameters<typeof detectLiveSupport>[0]));
const serverSupport = () => null;

export function assistantPromptHref(prompt: string): string {
  return `${liveAssistantHref}?q=${encodeURIComponent(prompt)}`;
}

/**
 * Primary focus of the Home page: one prominent voice CTA, a simple text fallback,
 * a clear status line when relevant, and three one-click example commands.
 */
export function HomeAssistantCard() {
  const id = useId();
  const [query, setQuery] = useState("");
  const support = useSyncExternalStore(subscribeNever, clientSupport, serverSupport);
  const micUnavailable = support !== null && !support.microphone;

  return (
    <section
      aria-labelledby={`${id}-heading`}
      data-home-assistant=""
      className="rounded-xl border bg-card p-6 shadow-xs sm:p-8"
    >
      <div className="mx-auto flex max-w-2xl flex-col items-start sm:items-center sm:text-center">
        <h2
          id={`${id}-heading`}
          className="font-heading text-2xl font-semibold tracking-tight text-balance text-foreground sm:text-3xl"
        >
          How can I help you today?
        </h2>
        <p className="mt-2 max-w-xl text-sm text-pretty text-muted-foreground sm:text-base">
          Ask about your business, update inventory, or record a field update.
        </p>

        <div className="mt-6 flex w-full flex-col items-stretch gap-3 sm:w-auto sm:flex-row sm:items-center sm:justify-center">
          <Link
            href={liveAssistantHref}
            data-primary-action=""
            className={cn(
              buttonVariants({ size: "lg" }),
              "h-12 gap-2.5 px-6 text-[15px] font-medium shadow-xs",
            )}
          >
            <Mic aria-hidden="true" className="size-4" strokeWidth={2} />
            Start talking
          </Link>
        </div>

        <form action={liveAssistantHref} method="get" className="mt-4 flex w-full max-w-xl gap-2">
          <label htmlFor={`${id}-input`} className="sr-only">
            Type a request for VaaniDesk
          </label>
          <input
            id={`${id}-input`}
            name="q"
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Or type a question, e.g. How many ceiling fans do we have?"
            autoComplete="off"
            enterKeyHint="send"
            className="h-11 min-w-0 flex-1 rounded-lg border border-input bg-background px-3.5 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40"
          />
          <Button type="submit" variant="outline" size="lg" className="h-11 shrink-0 px-4">
            <SendHorizontal aria-hidden="true" className="size-4" strokeWidth={1.75} />
            <span className="sr-only sm:not-sr-only">Ask</span>
          </Button>
        </form>

        <p className="mt-3 text-xs text-muted-foreground">
          Supports stock lookups, delivery updates, reorders, and policy questions. Nothing changes until you confirm.
        </p>

        {micUnavailable && (
          <p
            role="status"
            data-mic-warning=""
            className="mt-2.5 inline-flex items-center gap-1.5 rounded-md border border-warning/30 bg-warning/5 px-2.5 py-1 text-xs text-foreground"
          >
            <MicOff aria-hidden="true" className="size-3.5 text-warning" strokeWidth={1.75} />
            Microphone is not available in this browser. You can still type requests.
          </p>
        )}

        <div className="mt-6 w-full border-t pt-5">
          <p className="text-xs font-medium text-muted-foreground">Try asking</p>
          <ul
            data-example-prompts=""
            className="mt-2.5 flex flex-wrap gap-2 sm:justify-center"
          >
            {HOME_EXAMPLE_COMMANDS.map((example) => (
              <li key={example.id} className="max-w-full">
                <Link
                  href={assistantPromptHref(example.text)}
                  data-example-command={example.id}
                  className="group inline-flex max-w-full items-center gap-1.5 rounded-lg border bg-background px-3 py-1.5 text-left text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-accent/50 sm:text-sm"
                >
                  <span className="min-w-0 break-words">“{example.text}”</span>
                  <ArrowRight
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-primary"
                  />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
