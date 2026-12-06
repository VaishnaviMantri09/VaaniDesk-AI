import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LiveAssistantView } from "@/components/voice/live/live-assistant-view";
import { getProduct } from "@/lib/data/inventory";
import { INITIAL_LIVE_STATE, liveReducer, type LiveEvent, type LiveState } from "@/lib/voice/live/machine";
import { parseServerMessage, parseStockLookup } from "@/lib/voice/live/protocol";

const noop = () => {};
const server = (raw: Record<string, unknown>): LiveEvent => {
  const message = parseServerMessage(JSON.stringify(raw));
  if (!message) throw new Error(`fixture not understood: ${JSON.stringify(raw)}`);
  return { type: "SERVER", message };
};
const run = (events: LiveEvent[], from: LiveState = INITIAL_LIVE_STATE) => events.reduce(liveReducer, from);
const clean = (html: string) => html.replace(/<!-- -->/g, "");
const render = (state: LiveState) =>
  clean(
    renderToStaticMarkup(
      <LiveAssistantView
        state={state}
        support={{ websocket: true, microphone: true, audioOutput: true }}
        level={0}
        language="en-IN"
        onLanguageChange={noop}
        onStart={noop}
        onStartBilled={noop}
        onEnd={noop}
        onSend={() => true}
        onPress={noop}
        onConfirm={noop}
        onCancel={noop}
        onRequestHandoff={noop}
        onToggleMute={noop}
        onEnableSound={noop}
        onDismissNotice={noop}
      />,
    ),
  );

const READY = { type: "ready", session_id: "LIVE-TEST0001", max_session_seconds: 180, input_sample_rate: 16000, output_sample_rate: 24000 };
const GEMINI = run([{ type: "CONNECT" }, server({ ...READY, mode: "gemini", accepts: ["audio", "text"] })]);
const OFFLINE = run([{ type: "CONNECT" }, server({ ...READY, mode: "offline", accepts: ["text"] })]);
const SPOKEN: LiveEvent[] = [{ type: "RECORDING_STARTED" }, { type: "RECORDING_STOPPED", sent: true }];

const FOUND_RESULT = {
  outcome: "found",
  product: {
    id: "PRD-013",
    sku: "FN-CEL-1200",
    name: "Ceiling fan 1200 mm, energy efficient",
    category: "fans",
    unit: "pcs",
    available_qty: 84,
    reorder_level: 40,
    stock_status: "in-stock",
    updated_at: "2026-12-01T10:40:00+05:30",
  },
};
const STOCK_TOOL = { type: "tool", name: "check_product_stock", outcome: "found", result: FOUND_RESULT };

describe("stock tool results", () => {
  it("are parsed from the tool message, for the stock tool only", () => {
    const message = parseServerMessage(JSON.stringify(STOCK_TOOL));
    expect(message).toEqual({
      type: "tool",
      name: "check_product_stock",
      outcome: "found",
      stock: {
        outcome: "found",
        product: { id: "PRD-013", sku: "FN-CEL-1200", name: "Ceiling fan 1200 mm, energy efficient", unit: "pcs", availableQty: 84, reorderLevel: 40, stockStatus: "in-stock" },
      },
    });
    const other = parseServerMessage(JSON.stringify({ type: "tool", name: "search_company_documents", outcome: "found", result: FOUND_RESULT }));
    expect(other).toMatchObject({ stock: null });
    expect(parseServerMessage(JSON.stringify({ type: "tool", name: "check_product_stock", outcome: "found" }))).toMatchObject({ stock: null });
  });

  it("match the Inventory page's sample data", async () => {
    const page = (await getProduct("PRD-013"))!;
    const stock = parseStockLookup(FOUND_RESULT);
    expect(stock?.outcome === "found" && stock.product).toMatchObject({
      name: page.name,
      sku: page.sku,
      unit: page.unit,
      availableQty: page.availableQty,
      reorderLevel: page.reorderLevel,
    });
  });

  it("parse every outcome and reject unknown shapes", () => {
    expect(parseStockLookup({ outcome: "ambiguous", query: "fan", total_matches: 4, matches: [{ id: "PRD-013", sku: "FN-CEL-1200", name: "Ceiling fan" }, { id: 1 }] })).toEqual({
      outcome: "ambiguous",
      query: "fan",
      totalMatches: 4,
      matches: [{ id: "PRD-013", sku: "FN-CEL-1200", name: "Ceiling fan" }],
    });
    expect(parseStockLookup({ outcome: "not_found", query: "flux capacitor" })).toEqual({ outcome: "not_found", query: "flux capacitor" });
    expect(parseStockLookup({ outcome: "invalid_input", errors: ["query: Field required"] })).toEqual({ outcome: "invalid_input", errors: ["query: Field required"] });
    expect(parseStockLookup({ outcome: "error", message: "store unreadable" })).toEqual({ outcome: "error", message: "store unreadable" });
    expect(parseStockLookup({ outcome: "found", product: { id: "PRD-013" } })).toBeNull();
    expect(parseStockLookup({ outcome: "teleported" })).toBeNull();
    expect(parseStockLookup("found")).toBeNull();
  });

  it("shows a clean stock card inline while keeping raw tool metadata in collapsible diagnostics", () => {
    const state = run(
      [
        ...SPOKEN,
        server({ type: "transcript", role: "user", text: "How many ceiling fans do we have?" }),
        server(STOCK_TOOL),
        server({ type: "transcript", role: "assistant", text: "We have 84 ceiling fans." }),
        server({ type: "turn_complete" }),
      ],
      GEMINI,
    );
    expect(state.entries.map((e) => (e.kind === "message" ? e.role : e.kind))).toEqual(["user", "tool", "assistant"]);
    const html = render(state);
    expect(html).toContain('data-stock-result="found"');
    expect(html).toMatch(/data-stock-result="found"[\s\S]*In stock<\/span>/);
    expect(html).toMatch(/data-stock-qty=""[^>]*>84 pieces</);
    expect(html).toContain("Reorder at <span");
    expect(html).toMatch(/Reorder at <span[^>]*>40 pieces</);
    // Raw tool names are never shown on the page (the diagnostics panel was removed).
    expect(html).not.toContain("check_product_stock");
    expect(html).not.toContain("data-diagnostics");
  });

  it("shows not-found and invalid lookups plainly and logs unknown tools in diagnostics", () => {
    const html = render(
      run(
        [
          { type: "TEXT_SENT" },
          server({ type: "tool", name: "check_product_stock", outcome: "not_found", result: { outcome: "not_found", query: "flux capacitor" } }),
          server({ type: "tool", name: "check_product_stock", outcome: "invalid_input", result: { outcome: "invalid_input", errors: ["query: Field required"] } }),
          server({ type: "tool", name: "check_delivery_status", outcome: "error" }),
        ],
        OFFLINE,
      ),
    );
    expect(html).toContain("No product matched “flux capacitor”.");
    expect(html).toContain("Could not look up that product. Please include a product name.");
    expect(html).not.toContain("check_delivery_status");
  });
});

describe("a spoken turn with no transcription of the user", () => {
  const reply = [server({ type: "transcript", role: "assistant", text: "Could you say that again?" }), server({ type: "turn_complete" })];

  it("gets a notice above the reply, instead of an invented line", () => {
    const state = run([...SPOKEN, ...reply], GEMINI);
    expect(state.entries.map((e) => (e.kind === "message" ? e.role : e.kind === "notice" ? e.code : e.kind))).toEqual([
      "no_user_transcript",
      "assistant",
    ]);
    const html = render(state);
    expect(html).toContain("Your spoken words weren&#x27;t transcribed for this turn.");
    expect(html).not.toContain('data-message-role="user"');
  });

  it("takes the transcription if it arrives after the reply, in the same turn", () => {
    const state = run([...SPOKEN, ...reply, server({ type: "transcript", role: "user", text: "How many " }), server({ type: "transcript", role: "user", text: "ceiling fans?" })], GEMINI);
    expect(state.entries.map((e) => (e.kind === "message" ? `${e.role}:${e.turn}:${e.text}` : e.kind))).toEqual([
      "user:1:How many ceiling fans?",
      "assistant:1:Could you say that again?",
    ]);
  });

  it("is not flagged when the words were transcribed, or the turn was typed", () => {
    const heard = run([...SPOKEN, server({ type: "transcript", role: "user", text: "How many ceiling fans?" }), ...reply], GEMINI);
    expect(heard.entries.some((e) => e.kind === "notice")).toBe(false);
    const typed = run([{ type: "TEXT_SENT" }, ...reply], OFFLINE);
    expect(typed.entries.some((e) => e.kind === "notice")).toBe(false);
  });

  it("starts a fresh turn for the next press of the talk button", () => {
    const state = run([...SPOKEN, ...reply, ...SPOKEN, server({ type: "transcript", role: "user", text: "Exhaust fans?" })], GEMINI);
    const user = state.entries.find((e) => e.kind === "message" && e.role === "user");
    expect(user).toMatchObject({ turn: 2, text: "Exhaust fans?" });
  });
});

describe("demo vs live modes are clearly distinguished", () => {
  it("offline demo mode shows the Demo mode badge, no banner, and never claims Gemini Live", () => {
    const html = render(run([{ type: "TEXT_SENT" }, server({ type: "transcript", role: "assistant", text: "Stock: 84 pcs." })], OFFLINE));
    expect(html).toContain(">Demo mode<");
    expect(html).not.toContain("data-offline-stand-in");
    expect(html).not.toContain(">Gemini Live<");
  });

  it("Gemini mode shows the Gemini Live badge and no mode banners", () => {
    const html = render(GEMINI);
    expect(html).toContain(">Gemini Live<");
    expect(html).not.toContain("data-billed-session");
    expect(html).not.toContain("Press End when you finish");
    expect(html).not.toContain("data-offline-stand-in");
    expect(html).not.toContain("data-local-audio-test");
  });
});
