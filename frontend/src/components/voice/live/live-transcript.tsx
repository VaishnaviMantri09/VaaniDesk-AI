"use client";

import { useLayoutEffect, useRef } from "react";
import { AudioLines, Ban, CircleCheck, CircleX, Clock, Info, PackageSearch } from "lucide-react";

import { STOCK_STATUS_TONE } from "@/components/inventory/stock-status-badge";
import { StatusBadge, type Tone } from "@/components/shared/status-badge";
import type { StockStatus } from "@/lib/domain/inventory";
import { cn } from "@/lib/utils";
import { actionTitle, describeSessionEnd, noticeText, quantityText, resolutionLabel, stockStatusLabel } from "@/lib/voice/live/copy";
import { isOpen, type LiveState, type TranscriptEntry } from "@/lib/voice/live/machine";
import type { LiveLanguage, StockLookup } from "@/lib/voice/live/protocol";

export const ASSISTANT_NAME = "VaaniDesk";

export const ASSISTANT_EXAMPLES = [
  { id: "stock", text: "How many ceiling fans do we have?" },
  {
    id: "update",
    text: "Received 20 coils of 2.5 copper wire, supplier delivery",
  },
  { id: "reorder", text: "Reorder 100 coils of 4 sq mm wire" },
  { id: "policy", text: "What is the return window?" },
] as const;

type ExampleId = (typeof ASSISTANT_EXAMPLES)[number]["id"];

/** The empty conversation's text and examples, in the reply language chosen on the page. */
export const EMPTY_CONVERSATION_COPY: Record<
  LiveLanguage,
  {
    start: string;
    help: string;
    connecting: string;
    speakHint: string;
    typeHint: string;
    intro: string;
    tryAsking: string;
    examples: Record<ExampleId, string>;
  }
> = {
  "en-IN": {
    start: "Start a voice or text conversation",
    help: "How can I help you?",
    connecting: "Connecting...",
    speakHint: "Hold the microphone below to speak, type a message, or tap an example.",
    typeHint: "Type a message below or tap one of these examples to try it out.",
    intro: "Ask about stock, record a field update, or look up business policies. Nothing changes until you confirm.",
    tryAsking: "Try asking",
    examples: Object.fromEntries(ASSISTANT_EXAMPLES.map((e) => [e.id, e.text])) as Record<ExampleId, string>,
  },
  "hi-IN": {
    start: "आवाज़ या टेक्स्ट से बातचीत शुरू करें",
    help: "मैं आपकी कैसे मदद करूँ?",
    connecting: "कनेक्ट हो रहा है...",
    speakHint: "बोलने के लिए नीचे माइक्रोफ़ोन दबाकर रखें, संदेश टाइप करें, या कोई उदाहरण चुनें।",
    typeHint: "नीचे संदेश टाइप करें या इनमें से कोई उदाहरण चुनें।",
    intro: "स्टॉक के बारे में पूछें, फ़ील्ड अपडेट दर्ज करें, या कंपनी की नीतियाँ देखें। आपकी पुष्टि के बिना कुछ नहीं बदलता।",
    tryAsking: "पूछकर देखें",
    examples: {
      stock: "हमारे पास कितने सीलिंग फैन हैं?",
      update: "2.5 कॉपर वायर के 20 कॉइल आए, सप्लायर डिलीवरी",
      reorder: "4 sq mm वायर के 100 कॉइल का रीऑर्डर करो",
      policy: "रिटर्न की समय-सीमा क्या है?",
    },
  },
  "mr-IN": {
    start: "आवाजाने किंवा टाइप करून संभाषण सुरू करा",
    help: "मी तुमची काय मदत करू?",
    connecting: "कनेक्ट होत आहे...",
    speakHint: "बोलण्यासाठी खालील मायक्रोफोन दाबून ठेवा, संदेश टाइप करा किंवा एखादे उदाहरण निवडा.",
    typeHint: "खाली संदेश टाइप करा किंवा यापैकी एखादे उदाहरण निवडा.",
    intro: "स्टॉकबद्दल विचारा, फील्ड अपडेट नोंदवा किंवा कंपनीची धोरणे पहा. तुम्ही पुष्टी केल्याशिवाय काहीही बदलत नाही.",
    tryAsking: "विचारून पहा",
    examples: {
      stock: "आपल्याकडे किती सीलिंग फॅन आहेत?",
      update: "2.5 कॉपर वायरच्या 20 कॉइल आल्या, सप्लायर डिलिव्हरी",
      reorder: "4 sq mm वायरच्या 100 कॉइलची रीऑर्डर करा",
      policy: "रिटर्नची मुदत किती आहे?",
    },
  },
};

const HTML_LANG: Record<LiveLanguage, string> = {
  "en-IN": "en",
  "hi-IN": "hi",
  "mr-IN": "mr",
};

type LiveTranscriptProps = {
  state: LiveState;
  onSelectExample?: (text: string) => void;
  /** The reply language chosen on the page: the empty conversation's text follows it. */
  language?: LiveLanguage;
};

/**
 * Clean conversation area: messages, concise stock cards, and plain-language action confirmations.
 * Raw tool names and internal IDs are kept out of the conversation and placed in Technical details.
 */
export function LiveTranscript({ state, onSelectExample, language = "en-IN" }: LiveTranscriptProps) {
  const logRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const lastEntry = state.entries.at(-1);
  const lastLength = lastEntry?.kind === "message" ? lastEntry.text.length : 0;

  function handleScroll() {
    const log = logRef.current;
    if (log) followRef.current = log.scrollHeight - log.clientHeight - log.scrollTop < 48;
  }

  useLayoutEffect(() => {
    if (state.connection === "connecting") followRef.current = true;
    const log = logRef.current;
    if (log && followRef.current) log.scrollTop = log.scrollHeight;
  }, [state.entries.length, lastLength, state.awaitingReply, state.recording, state.connection]);

  const open = isOpen(state);
  const working = open && state.awaitingReply && !state.speaking && state.pendingRequest === null;
  const ended = describeSessionEnd(state);
  // Hide pure internal tool badges that carry no user-facing stock card.
  const visibleEntries = state.entries.filter((e) => e.kind !== "tool" || e.stock !== null);
  const hasConversation = visibleEntries.length > 0 || state.recording !== null || working;

  return (
    <div
      ref={logRef}
      onScroll={handleScroll}
      role="log"
      aria-live="polite"
      aria-label="Conversation"
      tabIndex={0}
      className="min-h-[18rem] max-h-[30rem] flex-1 overflow-y-auto px-4 py-5 focus-visible:-outline-offset-2 sm:min-h-[22rem] sm:max-h-[34rem] sm:px-6"
    >
      {!hasConversation ? (
        <EmptyConversation open={open} state={state} onSelectExample={onSelectExample} language={language} />
      ) : (
        <ol className="space-y-4">
          {visibleEntries.map((entry) => (
            <Entry key={entry.id} entry={entry} />
          ))}
          {state.recording !== null && <Placeholder role="user" text="Listening..." />}
          {working && <Placeholder role="assistant" text="Thinking..." />}
        </ol>
      )}

      {ended && (
        <p data-session-end="" className="mt-5 rounded-lg bg-muted px-3 py-2 text-center text-xs text-muted-foreground">
          {ended}
        </p>
      )}
    </div>
  );
}

function EmptyConversation({
  open,
  state,
  onSelectExample,
  language,
}: {
  open: boolean;
  state: LiveState;
  onSelectExample?: (text: string) => void;
  language: LiveLanguage;
}) {
  const takesAudio = state.session?.accepts.includes("audio") ?? false;
  const copy = EMPTY_CONVERSATION_COPY[language];
  return (
    <div
      data-transcript-empty=""
      data-language={language}
      lang={HTML_LANG[language]}
      className="mx-auto flex max-w-md flex-col items-center py-6 text-center sm:py-10"
    >
      <span aria-hidden="true" className="grid size-11 place-items-center rounded-full bg-accent text-primary">
        <AudioLines className="size-5" strokeWidth={1.75} />
      </span>
      <p className="mt-4 font-heading text-base font-semibold tracking-tight text-foreground">{open ? copy.help : copy.start}</p>
      <p className="mt-1.5 text-sm text-pretty text-muted-foreground">
        {state.connection === "connecting" ? copy.connecting : open ? (takesAudio ? copy.speakHint : copy.typeHint) : copy.intro}
      </p>

      {onSelectExample && (
        <div className="mt-5 w-full">
          <p className="text-xs font-medium text-muted-foreground">{copy.tryAsking}</p>
          <ul className="mt-2 flex flex-wrap justify-center gap-2">
            {ASSISTANT_EXAMPLES.map((example) => (
              <li key={example.id} className="max-w-full">
                <button
                  type="button"
                  data-demo-task={example.id}
                  onClick={() => onSelectExample(copy.examples[example.id])}
                  className="max-w-full rounded-lg border bg-background px-3 py-1.5 text-left text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-accent/50 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none sm:text-sm"
                >
                  &ldquo;{copy.examples[example.id]}&rdquo;
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Entry({ entry }: { entry: TranscriptEntry }) {
  switch (entry.kind) {
    case "message":
      return <MessageItem role={entry.role} text={entry.text} />;
    case "tool":
      return entry.stock ? (
        <li data-entry="stock" className="sm:ml-10">
          <StockResult stock={entry.stock} />
        </li>
      ) : null;
    case "resolution":
      return <ResolutionItem entry={entry} />;
    case "notice":
      return (
        <li data-entry="notice" data-notice={entry.code} className="sm:ml-10">
          <p className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-foreground">
            <Info aria-hidden="true" className="mt-px size-3.5 shrink-0 text-warning" />
            {noticeText({ code: entry.code, detail: null })}
          </p>
        </li>
      );
  }
}

function Avatar({ role }: { role: "user" | "assistant" }) {
  return role === "user" ? (
    <span
      aria-hidden="true"
      className="grid size-7 shrink-0 place-items-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground"
    >
      You
    </span>
  ) : (
    <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-accent text-primary">
      <AudioLines className="size-3.5" strokeWidth={2} />
    </span>
  );
}

function MessageItem({ role, text }: { role: "user" | "assistant"; text: string }) {
  const user = role === "user";
  return (
    <li data-message-role={role} className={cn("flex items-start gap-2.5", user && "flex-row-reverse")}>
      <Avatar role={role} />
      <div className={cn("flex min-w-0 flex-1 flex-col", user ? "items-end" : "items-start")}>
        <span className="sr-only">{user ? "You" : ASSISTANT_NAME}</span>
        <div
          className={cn(
            "max-w-[90%] rounded-xl px-3.5 py-2.5 sm:max-w-[82%]",
            user ? "rounded-tr-sm bg-primary text-primary-foreground" : "rounded-tl-sm border bg-muted/45 text-foreground",
          )}
        >
          <p className="text-sm leading-relaxed break-words whitespace-pre-line sm:text-[15px]">{text.trim()}</p>
        </div>
      </div>
    </li>
  );
}

function StockResult({ stock }: { stock: StockLookup }) {
  return (
    <div data-stock-result={stock.outcome} className="max-w-sm overflow-hidden rounded-xl border bg-card text-sm shadow-xs">
      {stock.outcome === "found" ? (
        <FoundStock product={stock.product} />
      ) : (
        <div className="flex items-start gap-2.5 p-3.5">
          <PackageSearch aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" strokeWidth={1.75} />
          <div className="min-w-0 text-foreground">
            {stock.outcome === "ambiguous" && (
              <>
                <p>Multiple products match &ldquo;{stock.query}&rdquo;:</p>
                <ul className="mt-1 list-disc pl-5 text-xs text-muted-foreground">
                  {stock.matches.map((m) => (
                    <li key={m.id}>{m.name}</li>
                  ))}
                </ul>
              </>
            )}
            {stock.outcome === "not_found" && <p>No product matched &ldquo;{stock.query}&rdquo;.</p>}
            {stock.outcome === "invalid_input" && <p>Could not look up that product. Please include a product name.</p>}
            {stock.outcome === "error" && <p>Couldn&apos;t check stock right now. Please try again.</p>}
          </div>
        </div>
      )}
    </div>
  );
}

function FoundStock({ product }: { product: Extract<StockLookup, { outcome: "found" }>["product"] }) {
  const tone: Tone = product.stockStatus in STOCK_STATUS_TONE ? STOCK_STATUS_TONE[product.stockStatus as StockStatus] : "neutral";
  return (
    <div className="p-3.5">
      <div className="flex items-start justify-between gap-3">
        <p className="font-medium text-foreground">{product.name}</p>
        <StatusBadge tone={tone} className="shrink-0">
          {stockStatusLabel(product.stockStatus)}
        </StatusBadge>
      </div>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <p className="flex items-baseline gap-1.5">
          <span data-stock-qty="" className="font-heading text-xl font-semibold tracking-tight text-foreground tabular-nums">
            {quantityText(product.availableQty, product.unit)}
          </span>
          <span className="text-xs text-muted-foreground">available</span>
        </p>
        <p className="text-xs text-muted-foreground">
          Reorder at <span className="font-medium text-foreground tabular-nums">{quantityText(product.reorderLevel, product.unit)}</span>
        </p>
      </div>
    </div>
  );
}

const RESOLUTION_ICONS = {
  executed: CircleCheck,
  cancelled: Ban,
  expired: Clock,
  failed: CircleX,
} as const;

function ResolutionItem({ entry }: { entry: Extract<TranscriptEntry, { kind: "resolution" }> }) {
  const Icon = RESOLUTION_ICONS[entry.outcome as keyof typeof RESOLUTION_ICONS] ?? Info;
  const executed = entry.outcome === "executed";
  const failed = entry.outcome === "failed";
  const result = entry.result;

  return (
    <li data-entry="resolution" data-action-id={entry.actionId} data-outcome={entry.outcome} className="sm:ml-10">
      <div
        className={cn(
          "rounded-xl border px-3.5 py-3",
          executed ? "border-success/35 bg-success/5" : failed ? "border-destructive/30 bg-destructive/5" : "bg-muted/40",
        )}
      >
        <p className="flex items-center gap-2 text-sm font-medium text-foreground">
          <Icon
            aria-hidden="true"
            className={cn("size-4 shrink-0", executed ? "text-success" : failed ? "text-destructive" : "text-muted-foreground")}
            strokeWidth={2}
          />
          <span>
            {entry.action ? actionTitle(entry.action) : "Action"} · {resolutionLabel(entry.outcome)}
          </span>
        </p>
        {executed && result?.summary && <p className="mt-1 text-sm text-foreground">{result.summary}</p>}
        {failed && result && result.reasons.length > 0 && <p className="mt-1 text-sm text-foreground">{result.reasons.join(" ")}</p>}
        {!executed && !failed && <p className="mt-1 text-xs text-muted-foreground">Nothing was changed.</p>}
      </div>
    </li>
  );
}

function Placeholder({ role, text }: { role: "user" | "assistant"; text: string }) {
  return (
    <li aria-hidden="true" data-placeholder={role} className={cn("flex items-center gap-2.5", role === "user" && "flex-row-reverse")}>
      <Avatar role={role} />
      <div className="inline-flex items-center gap-2 rounded-xl bg-muted px-3.5 py-2 text-sm text-muted-foreground">
        <span className="flex gap-1">
          {[0, 1, 2].map((dot) => (
            <span
              key={dot}
              className="size-1.5 animate-pulse rounded-full bg-primary motion-reduce:animate-none"
              style={{ animationDelay: `${dot * 200}ms` }}
            />
          ))}
        </span>
        {text}
      </div>
    </li>
  );
}
