import { describe, expect, it } from "vitest";

import { listSessions } from "@/lib/data/assistant";
import { listDispatches } from "@/lib/data/dispatches";
import { listProducts } from "@/lib/data/inventory";
import { listArticles } from "@/lib/data/knowledge";
import { listEscalations } from "@/lib/data/supervisor";
import { listTickets } from "@/lib/data/tickets";
import { listTeamMembers } from "@/lib/data/workspace";
import { ASSISTANT_ACTION_KINDS } from "@/lib/domain/assistant";
import { buildReplayScript } from "@/lib/voice/replay-script";
import { ACTION_COPY, type ReplayLookups, toReplaySessions } from "@/lib/voice/replay-view";
import { INITIAL_SESSION_STATE, transition } from "@/lib/voice/session-machine";
import { describeStatus } from "@/lib/voice/status";

const [sessions, members, products, dispatches, tickets, articles, escalations] = await Promise.all([
  listSessions(),
  listTeamMembers(),
  listProducts(),
  listDispatches(),
  listTickets(),
  listArticles(),
  listEscalations(),
]);
const lookups: ReplayLookups = { members, products, dispatches, tickets, articles, escalations };
const replays = toReplaySessions(sessions, lookups);
const byId = (id: string) => replays.find((r) => r.id === id)!;

describe("toReplaySessions", () => {
  it("covers every recorded session, most recent first", () => {
    expect(replays.map((r) => r.id)).toEqual(["SES-0106", "SES-0105", "SES-0104", "SES-0103", "SES-0102", "SES-0101"]);
  });

  it("preserves the original text, language and translation of every message", () => {
    for (const session of sessions) {
      const replay = byId(session.id);
      expect(replay.messages.map((m) => [m.id, m.role, m.language, m.text, m.translation, m.at])).toEqual(
        session.messages.map((m) => [m.id, m.role, m.language, m.text, m.translation, m.at]),
      );
    }
  });

  it("resolves the speaker and formats times in IST", () => {
    const replay = byId("SES-0104");
    expect(replay.speaker).toEqual({ name: "Sunil Jadhav", initials: "SJ", role: "Warehouse" });
    expect(replay.recordedOn).toBe("1 Dec 2026, 09:12 IST");
    expect(replay.messages[0].time).toBe("09:12:05");
    expect(replay.language).toBe("mr-IN");
    expect(replay.outcomeLabel).toBe("Escalated to a supervisor");
  });

  it("labels every referenced record from the data layer", () => {
    const refs = new Map(replays.flatMap((r) => r.messages.flatMap((m) => m.action?.refs ?? [])).map((ref) => [ref.id, ref.label]));
    expect(refs.get("PRD-001")).toBe("Copper wire 1.5 sq mm FR, 90 m coil");
    expect(refs.get("DSP-1043")).toBe("SO-0419 to Pune");
    expect(refs.get("ESC-0031")).toBe("Urgent priority · pending");
    expect(refs.get("KB-003")).toBe("Returns and replacement policy");
    expect(refs.get("TKT-2048")).toBe("Fan regulator noise after installation");
    for (const [id, label] of refs) expect(label, id).not.toBe(id);
  });

  it("is plain serializable data (safe to pass to client components)", () => {
    expect(JSON.parse(JSON.stringify(replays))).toStrictEqual(replays);
  });
});

describe("simulated action labels", () => {
  it("has copy for every action kind, and every note says the action was simulated", () => {
    expect(Object.keys(ACTION_COPY).sort()).toEqual([...ASSISTANT_ACTION_KINDS].sort());
    for (const copy of Object.values(ACTION_COPY)) expect(copy.note).toMatch(/^Simulated: /);
  });

  it("demonstrates all five action kinds across the sample conversations", () => {
    const kinds = new Set(replays.flatMap((r) => r.messages.flatMap((m) => (m.action ? [m.action.kind] : []))));
    expect([...kinds].sort()).toEqual([...ASSISTANT_ACTION_KINDS].sort());
  });

  it("never describes an action as performed on a live system", () => {
    const copy = JSON.stringify(ACTION_COPY).toLowerCase();
    for (const claim of ["updated", "created ticket", "dispatched", "notified the", "saved to", "submitted to the"]) {
      expect(copy).not.toContain(claim);
    }
  });
});

describe("describeStatus", () => {
  const session = byId("SES-0104");
  const script = buildReplayScript(session.messages);
  const phases = script.map((b) => b.phase);
  const at = (...events: Parameters<typeof transition>[1][]) =>
    events.reduce((s, e) => transition(s, e, phases), INITIAL_SESSION_STATE);

  it("explains each phase in the session's language", () => {
    expect(describeStatus(INITIAL_SESSION_STATE, script, session).title).toBe("Ready");
    expect(describeStatus(at({ type: "START" }), script, session).detail).toMatch(/No microphone/);
    expect(describeStatus(at({ type: "START" }, { type: "CONNECTED" }), script, session)).toEqual({
      title: "Listening",
      detail: "Sunil Jadhav is speaking in Marathi",
    });
    const processing = at({ type: "START" }, { type: "CONNECTED" }, { type: "ADVANCE" }, { type: "ADVANCE" });
    expect(describeStatus(processing, script, session)).toEqual({ title: "Processing", detail: "Checking sample inventory" });
    expect(describeStatus({ ...processing, paused: true }, script, session).title).toBe("Paused");
    expect(describeStatus(at({ type: "START" }, { type: "FAIL", message: "Simulated drop" }), script, session)).toEqual({
      title: "Connection interrupted",
      detail: "Simulated drop",
    });
    expect(describeStatus(at({ type: "START" }, { type: "END" }), script, session).title).toBe("Session ended");
  });
});
