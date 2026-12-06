import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { generateStaticParams } from "@/app/(app)/supervisor/[escalationId]/page";
import { DashboardLive } from "@/components/dashboard/dashboard-live";
import { DispatchRelatedRecords } from "@/components/dispatches/dispatch-related";
import { describeSimulatedChanges, SimulatedChangesNotice } from "@/components/simulation/simulated-changes-notice";
import { SimulationSessionProvider, useSimulationSession, useTicketUpdates, useEscalationDecisions } from "@/components/simulation/simulation-session";
import {
  ActingAs,
  describeEscalationEffects,
  describeSourceEffect,
  EscalationChooseStep,
  EscalationDoneStep,
  EscalationReviewStep,
} from "@/components/supervisor/escalation-decision-dialog";
import { EscalationDetail } from "@/components/supervisor/escalation-detail";
import { EscalationSource } from "@/components/supervisor/escalation-source";
import { EscalationWorkspace } from "@/components/supervisor/escalation-workspace";
import { TicketDetail } from "@/components/tickets/ticket-detail";
import { TicketEscalations } from "@/components/tickets/ticket-related";
import { TicketWorkspace } from "@/components/tickets/ticket-workspace";
import { buildSimulatedActivity } from "@/lib/activity";
import { listSessions } from "@/lib/data/assistant";
import { listCustomers } from "@/lib/data/customers";
import { getDispatchDetail, listDispatches } from "@/lib/data/dispatches";
import { listProducts } from "@/lib/data/inventory";
import { getDataSnapshot } from "@/lib/data/sample";
import { getEscalationDetail, listEscalations } from "@/lib/data/supervisor";
import { getTicketDetail, listTickets } from "@/lib/data/tickets";
import { getCurrentMember, getWorkspace, listTeamMembers } from "@/lib/data/workspace";
import {
  applyEscalationDecisions,
  type Escalation,
  escalationAuthority,
  type EscalationDecisionEntry,
  type EscalationDecisionErrors,
  type EscalationDecisionLedger,
  escalationDecisionOptions,
  type EscalationStatus,
  recordEscalationDecision,
  recordEscalationNote,
  recordEscalationPriority,
  recordEscalationReassign,
  validateEscalationDecision,
} from "@/lib/domain/supervisor";
import { recordTicketStatusChange, type TicketUpdateLedger, withEscalationDecisions } from "@/lib/domain/tickets";
import { formatDateTime } from "@/lib/format";

const [{ asOf: NOW }, escalations, tickets, dispatches, sessions, customers, products, team, actor] = await Promise.all([
  getDataSnapshot(),
  listEscalations(),
  listTickets(),
  listDispatches(),
  listSessions(),
  listCustomers(),
  listProducts(),
  listTeamMembers(),
  getCurrentMember(),
]);
const members = team.map(({ id, name, role }) => ({ id, name, role }));
const ticketMembers = team.map(({ id, name, role, languages }) => ({ id, name, role, languages }));
const OWNER = { members, actorId: actor.id, effectiveAt: NOW };
const byId = (id: string) => escalations.find((e) => e.id === id)!;

function decisionsOf(...steps: [string, EscalationStatus, string?][]): EscalationDecisionLedger {
  let ledger: EscalationDecisionLedger = [];
  for (const [escalationId, target, note = ""] of steps) {
    const result = recordEscalationDecision(escalations, ledger, { escalationId, target, note }, OWNER);
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    ledger = result.ledger;
  }
  return ledger;
}

type Ledgers = { escalation?: EscalationDecisionLedger; ticket?: TicketUpdateLedger };
const render = (node: ReactNode, { escalation = [], ticket = [] }: Ledgers = {}) =>
  renderToStaticMarkup(
    <SimulationSessionProvider initialEscalationLedger={escalation} initialTicketLedger={ticket}>
      {node}
    </SimulationSessionProvider>,
  );

const ids = (html: string, name: string) => [...html.matchAll(new RegExp(`${name}="([^"]+)"`, "g"))].map((m) => m[1]);
/** Text of a fragment as a reader meets it: tags become spaces, entities decoded, whitespace collapsed. */
const text = (html: string) =>
  html
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .replace(/\( /g, "(")
    .replace(/ \)/g, ")")
    .replace(/ ([.,:;])/g, "$1")
    .trim();
const slice = (html: string, attr: string, end = "</tr>") => {
  const start = html.indexOf(attr);
  if (start < 0) throw new Error(`missing ${attr}`);
  return html.slice(start, html.indexOf(end, start));
};
const cardsOnly = (html: string) => html.slice(html.indexOf("data-escalation-cards"));
const tableOnly = (html: string) => slice(html, "data-escalation-table", "</table>");

/** Claims a simulated feature must never make. */
const FALSE_CLAIMS = [/successfully saved/i, /\bsynced\b/i, /(supervisor|customer|team member) (was )?notified(?! )/i, /message sent/i, /email sent/i, /ticket (was )?(resolved|closed) automatically/i];

describe("supervisor pages", () => {
  it("prerenders a page for every sample escalation", async () => {
    expect((await generateStaticParams()).map((p) => p.escalationId)).toEqual(["ESC-0029", "ESC-0030", "ESC-0031", "ESC-0032", "ESC-0033"]);
  });
});

describe("supervisor queue", () => {
  const workspace = (ledgers: Ledgers = {}, actorId = actor.id) =>
    render(
      <EscalationWorkspace
        escalations={escalations}
        tickets={tickets}
        dispatches={dispatches}
        sessions={sessions}
        customers={customers}
        members={members}
        actorId={actorId}
        asOf={NOW}
      />,
      ledgers,
    );
  const html = workspace();

  it("shows only the title, one filter row and the list: no summary cards, pills, badges or Operations tabs", () => {
    expect(html).not.toContain("data-summary-card");
    expect(html).not.toContain("data-filter-pill");
    expect(html).not.toContain("data-operations-tabs");
    expect(html).not.toContain("data-simulated-notice");
    for (const [label, control] of [["Search escalations", "input"], ["Status", "select"], ["Priority", "select"], ["Source", "select"], ["Supervisor", "select"]] as const) {
      const id = html.match(new RegExp(`<label for="([^"]+)"[^>]*>${label}</label>`))?.[1];
      expect(id, label).toBeDefined();
      expect(html).toMatch(new RegExp(`<${control}[^>]*id="${id}"`));
    }
    for (const option of ["All statuses", "Awaiting decision", "Decided", "Pending", "Acknowledged", "Resolved", "Dismissed"]) {
      expect(html).toContain(`>${option}</option>`);
    }
  });

  it("lists escalations as a compact table and cards, unresolved first (most urgent, then oldest)", () => {
    const order = ["ESC-0031", "ESC-0032", "ESC-0033", "ESC-0030", "ESC-0029"];
    expect(ids(tableOnly(html), "data-escalation-row")).toEqual(order);
    expect(ids(cardsOnly(html), "data-escalation-card")).toEqual(order);
    expect(html).not.toContain("<details");
    expect(html).toMatch(/<p role="status" data-result-count="" class="sr-only">Showing 5 of 5 escalations<\/p>/);
  });

  it("links every escalation to its own page", () => {
    for (const e of escalations) expect(html).toMatch(new RegExp(`data-escalation-link="${e.id}"[^>]*href="/supervisor/${e.id}"|href="/supervisor/${e.id}"[^>]*data-escalation-link="${e.id}"`));
  });

  it("offers one Decide action, only on escalations awaiting a decision; the other actions live on the escalation's page", () => {
    expect(ids(tableOnly(html), "data-escalation-id")).toEqual(["ESC-0031", "ESC-0032", "ESC-0033"]);
    expect(text(slice(tableOnly(html), 'data-escalation-row="ESC-0031"'))).toContain("Decide ESC-0031");
    expect(html).not.toContain("data-escalation-session-action");
    expect(slice(tableOnly(html), 'data-escalation-row="ESC-0029"')).not.toContain("data-escalation-action");
  });

  it("shows the issue, related record, priority, supervisor and waiting time in each row", () => {
    const row = text(slice(tableOnly(html), 'data-escalation-row="ESC-0031"'));
    const reason = escalations.find((e) => e.id === "ESC-0031")!.reason;
    expect(row).toContain(`ESC-0031 ${reason}`);
    expect(row).toContain("Dispatch DSP-1043 Urgent Rahul Deshmukh 2 h 14 min");
    expect(slice(tableOnly(html), 'data-escalation-row="ESC-0031"')).toMatch(/href="\/dispatches\/DSP-1043"/);
    expect(slice(tableOnly(html), 'data-escalation-row="ESC-0032"')).toMatch(/href="\/tickets\/TKT-2041"/);
    // Decided escalations show their outcome instead of a waiting time.
    expect(text(slice(tableOnly(html), 'data-escalation-row="ESC-0029"'))).toMatch(/Resolved|Dismissed/);
  });

  it("marks only urgent escalations awaiting a decision, subtly", () => {
    const urgent = escalations.filter((e) => e.priority === "urgent" && (e.status === "pending" || e.status === "acknowledged")).map((e) => e.id);
    expect(urgent.length).toBeGreaterThan(0);
    expect([...tableOnly(html).matchAll(/data-escalation-row="([^"]+)" data-urgent=""/g)].map((m) => m[1])).toEqual(urgent);
  });

  it("offers a member who may not decide nothing: support staff see no Decide button, manager not on owner's escalation", () => {
    const support = workspace({}, "TM-06");
    expect(support).not.toContain("data-escalation-action");
    expect(ids(tableOnly(workspace({}, "TM-02")), "data-escalation-id")).toEqual(["ESC-0031", "ESC-0032"]);
  });

  it("recomputes order and rows from this tab's decisions", () => {
    const escalation = decisionsOf(["ESC-0033", "resolved", "Approved as a one-time exception"], ["ESC-0031", "acknowledged"]);
    const live = workspace({ escalation });
    expect(ids(tableOnly(live), "data-escalation-row")).toEqual(["ESC-0031", "ESC-0032", "ESC-0033", "ESC-0030", "ESC-0029"]);
    expect(text(slice(tableOnly(live), 'data-escalation-row="ESC-0033"'))).toContain("Resolved");
    expect(live).not.toContain("Simulated · sample");
    expect(ids(tableOnly(live), "data-escalation-id")).toEqual(["ESC-0031", "ESC-0032"]);
    expect(text(live)).toContain("2 simulated escalation decisions in this tab.");
  });
});

describe("the shared simulated-changes notice with four ledgers", () => {
  it("names only the kinds present, as A, B, C and D", () => {
    expect(describeSimulatedChanges(0, 0, 0, 0)).toBe("");
    expect(describeSimulatedChanges(0, 0, 0, 1)).toBe("1 simulated escalation decision");
    expect(describeSimulatedChanges(0, 0, 2, 3)).toBe("2 simulated ticket updates and 3 simulated escalation decisions");
    expect(describeSimulatedChanges(1, 1, 1, 1)).toBe(
      "1 simulated stock adjustment, 1 simulated dispatch status change, 1 simulated ticket update and 1 simulated escalation decision",
    );
    // The three-argument form used before Milestone 8 is unchanged.
    expect(describeSimulatedChanges(2, 1, 0)).toBe("2 simulated stock adjustments and 1 simulated dispatch status change");
  });

  it("counts the decision ledger separately and says nobody was notified", () => {
    const html = render(<SimulatedChangesNotice />, { escalation: decisionsOf(["ESC-0031", "acknowledged"]) });
    expect(html).toContain('data-stock-adjustments="0" data-dispatch-changes="0" data-ticket-updates="0" data-escalation-decisions="1"');
    expect(text(html)).toContain("1 simulated escalation decision in this tab.");
    expect(text(html)).toContain("no courier or customer was contacted or team member notified: reloading");
    expect(html).toContain('data-simulated-notice="1"');
  });

  it("renders nothing with all four ledgers empty, as before", () => {
    expect(render(<SimulatedChangesNotice />)).toBe("");
  });

  it("keeps the ledgers independent: a decision adds to the decision count only", () => {
    let summary: ReturnType<typeof useSimulationSession> | null = null;
    function Probe() {
      summary = useSimulationSession();
      return null;
    }
    render(<Probe />, { escalation: decisionsOf(["ESC-0031", "acknowledged"], ["ESC-0031", "resolved", "Done"]) });
    expect(summary).toMatchObject({ stockAdjustments: 0, dispatchChanges: 0, ticketUpdates: 0, escalationDecisions: 2 });
  });
});

describe("the session validates ticket updates against the latest decisions", () => {
  type Session = { tickets: ReturnType<typeof useTicketUpdates>; decisions: ReturnType<typeof useEscalationDecisions> };
  const capture = (ledgers: Ledgers = {}) => {
    let session: Session | null = null;
    function Probe() {
      session = { tickets: useTicketUpdates(), decisions: useEscalationDecisions() };
      return null;
    }
    render(<Probe />, ledgers);
    return session!;
  };
  const resolveDraft = { ticketId: "TKT-2041", target: "resolved" as const, note: "Redelivered" };
  const ticketContext = { members: ticketMembers, escalations, effectiveAt: NOW };

  it("blocks resolving TKT-2041 with no decisions, and allows it once ESC-0032 is resolved in this tab", () => {
    const blocked = capture().tickets.recordStatus(tickets, resolveDraft, ticketContext);
    expect(blocked.ok || blocked.errors.target?.code).toBe("target-escalation-pending");
    const allowed = capture({ escalation: decisionsOf(["ESC-0032", "resolved", "Done"]) }).tickets.recordStatus(tickets, resolveDraft, ticketContext);
    expect(allowed.ok && allowed.update).toMatchObject({ ticketId: "TKT-2041", newStatus: "resolved", sequence: 1 });
  });

  it("sees a decision confirmed earlier in the same tick, and a rejected decision appends nothing", () => {
    const session = capture();
    const rejected = session.decisions.record(escalations, { escalationId: "ESC-0032", target: "resolved", note: "" }, OWNER);
    expect(rejected.ok).toBe(false);
    const decided = session.decisions.record(escalations, { escalationId: "ESC-0032", target: "resolved", note: "Redelivered" }, OWNER);
    expect(decided.ok && decided.decision.sequence).toBe(1); // the rejected one took no sequence number
    // The ticket confirmation reads the latest decision ledger, not the render it was captured in.
    const resolved = session.tickets.recordStatus(tickets, resolveDraft, ticketContext);
    expect(resolved.ok).toBe(true);
    // A decision recorded through the session never touched the ticket ledger.
    expect(session.tickets.ledger).toEqual([]);
  });

  it("validates against the same escalations as the pure domain path", () => {
    const decisions = decisionsOf(["ESC-0032", "dismissed", "Withdrawn"]);
    const pure = recordTicketStatusChange(tickets, [], resolveDraft, withEscalationDecisions(ticketContext, decisions));
    const viaSession = capture({ escalation: decisions }).tickets.recordStatus(tickets, resolveDraft, ticketContext);
    expect(viaSession).toEqual(pure);
  });
});

describe("decision dialog steps", () => {
  const choose = (id: string, draft = { target: null as EscalationStatus | null, note: "" }, errors: EscalationDecisionErrors = {}, actorId = actor.id, from: readonly Escalation[] = escalations) => {
    const escalation = from.find((e) => e.id === id)!;
    return renderToStaticMarkup(
      <EscalationChooseStep
        escalation={escalation}
        members={members}
        authority={escalationAuthority(escalation, actorId, members)}
        options={escalationDecisionOptions(escalation)}
        draft={draft}
        errors={errors}
        onChange={() => { }}
        onSubmit={() => { }}
        onCancel={() => { }}
      />,
    );
  };
  const preview = (id: string, target: EscalationStatus, note: string, from: readonly Escalation[] = escalations) => {
    const result = validateEscalationDecision(from, { escalationId: id, target, note }, OWNER);
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    return result.preview;
  };
  const review = (id: string, target: EscalationStatus, note: string) =>
    renderToStaticMarkup(<EscalationReviewStep preview={preview(id, target, note)} members={members} escalations={escalations} tickets={tickets} onBack={() => { }} onConfirm={() => { }} />);

  it("states that the owner decides ESC-0031 on behalf of the assigned supervisor", () => {
    const t = text(choose("ESC-0031"));
    expect(t).toContain("Current status Pending Priority Urgent Assigned supervisor Rahul Deshmukh (Operations manager) Raised from Dispatch DSP-1043");
    expect(t).toContain(
      "You are deciding as Priya Sharma (Owner), on behalf of Rahul Deshmukh, the assigned supervisor. The decision is recorded as made on their behalf.",
    );
    expect(choose("ESC-0031")).toContain('data-acting="on-behalf"');
    expect(choose("ESC-0033")).toContain('data-acting="assigned"');
    expect(text(choose("ESC-0033"))).toContain("You are deciding as Priya Sharma (Owner), the assigned supervisor.");
  });

  it("offers every decision on a pending escalation, and explains the one an acknowledged escalation cannot take", () => {
    expect(ids(choose("ESC-0031"), "data-target")).toEqual(["acknowledged", "resolved", "dismissed"]);
    const ack = choose("ESC-0032");
    expect(ids(ack, "data-target")).toEqual(["resolved", "dismissed"]);
    expect(ids(ack, "data-blocked-action")).toEqual(["acknowledged"]);
    expect(text(ack)).toContain("Acknowledge: It is already acknowledged.");
    expect(text(ack)).toContain("Decided and handled, for example an approval given. A resolution note is required.");
  });

  it("asks for a resolution note or a reason for dismissing, and an optional note when acknowledging", () => {
    expect(text(choose("ESC-0031", { target: "resolved", note: "" }))).toContain("Resolution note Required.");
    expect(choose("ESC-0031", { target: "resolved", note: "" })).toContain('aria-required="true"');
    expect(text(choose("ESC-0031", { target: "dismissed", note: "" }))).toContain("Reason for dismissing Required.");
    const ack = choose("ESC-0031", { target: "acknowledged", note: "" });
    expect(text(ack)).toContain("Note (optional)");
    expect(ack).not.toContain("aria-required");
    expect(text(choose("ESC-0031", { target: "resolved", note: "  two   words " }))).toContain("9/200");
  });

  it("shows validation errors on their fields", () => {
    const result = validateEscalationDecision(escalations, { escalationId: "ESC-0031", target: null, note: "x".repeat(201) }, OWNER);
    if (result.ok) throw new Error();
    const html = choose("ESC-0031", { target: null, note: "x".repeat(201) }, result.errors);
    expect(text(html)).toContain("Error: Choose a decision.");
    expect(text(html)).toContain("Error: Shorten it to 200 characters or fewer (it has 201).");
    expect(html).toMatch(/aria-invalid="true"[^>]*aria-describedby="[^"]*-note-hint [^"]*-note-error"/);
  });

  it("says a final escalation takes no decision", () => {
    const t = text(choose("ESC-0029"));
    expect(t).toContain("No decision is possible. Resolved escalations are final.");
    expect(choose("ESC-0029")).not.toContain("data-target");
    expect(choose("ESC-0029")).not.toContain('type="submit"');
  });

  it("tells a member who may not decide why, and offers no choice", () => {
    for (const [actorId, message] of [
      ["TM-06", "Sneha Kulkarni (Customer support) cannot decide escalations."],
      ["TM-02", "Rahul Deshmukh can decide only escalations assigned to them. This one is assigned to Priya Sharma; they or the owner can decide it."],
    ] as const) {
      const html = choose("ESC-0033", undefined, {}, actorId);
      expect(html).toContain('data-acting="not-permitted"');
      expect(html).toContain('role="alert"');
      expect(text(html)).toContain(`You cannot decide this escalation. ${message}`);
      expect(html).not.toContain("data-target");
      expect(text(html)).toContain("Close");
    }
    expect(renderToStaticMarkup(<ActingAs authority={escalationAuthority(byId("ESC-0031"), "TM-99", members)} members={members} escalation={byId("ESC-0031")} />)).toContain(
      "TM-99 is not in the team",
    );
  });

  it("reviews resolving ESC-0032: statuses, who decides for whom, sample time, note, effects and what it means for TKT-2041", () => {
    const html = review("ESC-0032", "resolved", "Redelivery confirmed for this afternoon");
    const t = text(html);
    expect(t).toContain("Status Acknowledged → to Resolved");
    expect(t).toContain("Decided by Priya Sharma (Owner), on behalf of Rahul Deshmukh (the assigned supervisor)");
    expect(t).toContain(`Resolved at ${formatDateTime(NOW)} (the sample data's current time, not your clock)`);
    expect(t).toContain("Resolution note Redelivery confirmed for this afternoon");
    expect(t).toContain("No longer counted as a pending escalation");
    expect(t).toContain("The dashboard's high-or-urgent escalation figure drops by one.");
    expect(t).toContain("Support ticket TKT-2041 can then be resolved by its owner. The ticket itself is not changed: it stays open.");
    expect(t).toContain("This is a simulated escalation decision.");
    expect(t).toContain("No supervisor, team member or customer is notified; tickets, dispatches, stock and conversations are not changed");
    for (const claim of FALSE_CLAIMS) expect(t).not.toMatch(claim);
  });

  it("reviews acknowledging, dismissing and dispatch or conversation sources", () => {
    const ack = text(review("ESC-0033", "acknowledged", ""));
    expect(ack).toContain("Acknowledged at");
    expect(ack).toContain("Note None");
    expect(ack).toContain("Decided by Priya Sharma (Owner)");
    expect(ack).not.toContain("on behalf of");
    expect(ack).toContain("Still counted as a pending escalation (awaiting a decision)");
    expect(ack).toContain("TKT-2047 stays blocked: an acknowledged escalation still awaits a decision");
    const dismiss = text(review("ESC-0031", "dismissed", "Stock arrived"));
    expect(dismiss).toContain("Reason for dismissing Stock arrived");
    expect(dismiss).toContain("Dispatch DSP-1043 is not changed. Escalation decisions never change a dispatch, stock or a ticket.");
  });

  it("describes the effects and the source in plain words", () => {
    const resolved = applyEscalationDecisions(escalations, decisionsOf(["ESC-0033", "resolved", "x"])).find((e) => e.id === "ESC-0033")!;
    expect(describeEscalationEffects(byId("ESC-0033"), resolved)).toEqual([
      "No longer counted as a pending escalation: it leaves the dashboard's Needs attention list and moves to the decided part of the queue.",
    ]);
    expect(describeEscalationEffects(byId("ESC-0029"), byId("ESC-0029"))).toEqual(["Escalation figures are unchanged."]);
    // Another escalation still awaiting a decision on the same ticket keeps it blocked.
    const second: Escalation = { ...byId("ESC-0032"), id: "ESC-0099", status: "pending", updatedAt: byId("ESC-0032").createdAt };
    const both = [...escalations, second];
    const result = validateEscalationDecision(both, { escalationId: "ESC-0032", target: "resolved", note: "x" }, OWNER);
    if (!result.ok) throw new Error();
    expect(describeSourceEffect(result.preview, both, tickets)).toBe("TKT-2041 stays blocked by ESC-0099, still awaiting a decision. The ticket itself is not changed.");
  });

  it("confirms what was recorded, for whom, and that nobody was told", () => {
    const [decision] = decisionsOf(["ESC-0031", "acknowledged"]) as EscalationDecisionEntry[];
    const t = text(renderToStaticMarkup(<EscalationDoneStep decision={decision} members={members} onDone={() => { }} />));
    expect(t).toContain("Simulated decision recorded");
    expect(t).toContain("ESC-0031 now shows Acknowledged in this tab, decided by Priya Sharma (Owner), on behalf of Rahul Deshmukh. It is entry #1 in this tab's simulated session activity.");
    expect(t).toContain("No supervisor, team member or customer was notified. Tickets, dispatches, stock and conversations are unchanged.");
  });
});

describe("escalation page", async () => {
  const detailOf = async (id: string) => (await getEscalationDetail(id as Escalation["id"]))!;
  const page = (d: Awaited<ReturnType<typeof detailOf>>, ledgers: Ledgers = {}, actorId = actor.id) =>
    render(
      <>
        <EscalationDetail
          escalation={d.escalation}
          siblings={d.siblings}
          tickets={d.source.kind === "ticket" && d.source.ticket ? [d.source.ticket] : []}
          members={members}
          actorId={actorId}
          asOf={NOW}
        />
        <EscalationSource escalation={d.escalation} siblings={d.siblings} source={d.source} members={members} asOf={NOW} />
      </>,
      ledgers,
    );
  const esc0032 = await detailOf("ESC-0032");

  it("shows status, priority, the decision actions, details, waiting time and what it blocks", () => {
    const html = page(esc0032);
    const t = text(html);
    expect(t).toContain("Status Acknowledged High");
    expect(t).toContain("Assigned supervisor Rahul Deshmukh (Operations manager) Raised by Sneha Kulkarni (Customer support) Raised from Support ticket TKT-2041");
    expect(t).toContain("Waiting 1 h 48 min");
    expect(t).toContain("Closed at Not decided");
    // Decide plus the three secondary actions, without decorative icons; options and reasons are in the dialogs.
    for (const action of ["reassign", "priority", "note"]) expect(html).toContain(`data-escalation-session-action="${action}"`);
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("data-next-step");
    expect(html).not.toContain("data-deciders");
    expect(html).not.toContain("data-status-statement");
    expect(html).not.toContain("data-reason-panel"); // the reason is the page heading's description; the outcome shows once decided
    expect(html).toContain('data-blocks="blocked"');
    expect(t).toContain("Blocks resolving TKT-2041.");
    expect(html).not.toContain("data-session-activity");
    expect(html).toMatch(/data-escalation-action="decide" data-escalation-id="ESC-0032"/);
    expect(html).toContain('href="/tickets/TKT-2041"');
    expect(html).not.toContain("data-sample-note");
  });

  it("applies this tab's decision: final status, outcome, and unblocked ticket (unchanged)", () => {
    const escalation = decisionsOf(["ESC-0032", "resolved", "Redelivery confirmed"]);
    const html = page(esc0032, { escalation });
    const t = text(html);
    expect(t).toContain("Status Resolved High");
    expect(t).toContain("Closed at 1 Dec 2026, 11:30 IST");
    expect(t).not.toContain("(simulated, sample time)");
    expect(t).toContain("Resolution note Redelivery confirmed");
    expect(t).not.toContain("Waiting");
    expect(html).not.toContain("data-escalation-action");
    expect(html).not.toContain("data-escalation-session-action");
    expect(html).toContain('data-blocks="unblocked"');
    expect(t).toContain("No longer blocks TKT-2041.");
    expect(text(slice(html, 'data-source-record="TKT-2041"', "</div>"))).toContain("Open");
    expect(html).not.toContain("data-session-activity");
  });

  it("shows a dispatch source as it stands, blocking nothing, and a conversation source", async () => {
    const dispatchHtml = page(await detailOf("ESC-0031"));
    expect(dispatchHtml).toContain('data-escalation-source="dispatch"');
    expect(text(slice(dispatchHtml, 'data-source-record="DSP-1043"', "</div>"))).toContain("Scheduled");
    expect(dispatchHtml).not.toContain("data-blocks");
    const conversation = page(await detailOf("ESC-0030"));
    expect(conversation).toContain('data-escalation-source="assistant-session"');
    expect(conversation).toContain('href="/assistant"');
    expect(text(conversation)).toContain("Mehta Lighting House order query");
    expect(conversation).toContain('data-current-status="dismissed"');
    expect(text(conversation)).toContain("Reason for dismissing No action needed; the team member followed up with the customer directly.");
  });

  it("lets the owner decide when the owner is the assigned supervisor", async () => {
    const html = page(await detailOf("ESC-0033"));
    expect(text(html)).toContain("Assigned supervisor Priya Sharma (Owner)");
    expect(html).toMatch(/data-escalation-action="decide" data-escalation-id="ESC-0033"/);
  });

  it("has no Decide action for a member who may not decide, and says why", () => {
    const html = page(esc0032, {}, "TM-07");
    expect(html).not.toContain("data-escalation-action");
    expect(html).not.toContain("data-escalation-session-action");
    expect(html).toContain('data-acting="not-permitted"');
    expect(text(html)).toContain("Anjali Verma (Customer support) cannot decide escalations.");
  });

  it("says a ticket stays blocked by another escalation that still awaits a decision", () => {
    const second: Escalation = { ...esc0032.escalation, id: "ESC-0099", status: "pending", updatedAt: esc0032.escalation.createdAt };
    const siblings = [...esc0032.siblings, second];
    const decided = recordEscalationDecision(siblings, [], { escalationId: "ESC-0032", target: "resolved", note: "Done" }, OWNER);
    if (!decided.ok) throw new Error();
    const html = render(<EscalationSource escalation={esc0032.escalation} siblings={siblings} source={esc0032.source} members={members} asOf={NOW} />, {
      escalation: decided.ledger,
    });
    expect(html).toContain('data-blocks="still-blocked"');
    expect(text(html)).toContain("TKT-2041 is still blocked by ESC-0099. Open ESC-0099");
    expect(html).toContain('href="/supervisor/ESC-0099"');
  });
});

describe("session consistency across supervisor, tickets, dashboard and dispatch pages", async () => {
  const [workspace, ticketDetail, dispatchDetail] = await Promise.all([
    getWorkspace(),
    getTicketDetail("TKT-2041"),
    getDispatchDetail("DSP-1043"),
  ]);
  const productNames = Object.fromEntries(products.map((p) => [p.id, p.name]));
  const view = { workspace, member: actor, productNames, initialActivity: [] as const };
  const dashboard = (ledgers: Ledgers = {}) => render(<DashboardLive {...view} />, ledgers);
  const ticketPage = (ledgers: Ledgers = {}) =>
    render(
      <>
        <TicketDetail
          ticket={ticketDetail!.ticket}
          tickets={tickets}
          members={ticketMembers}
          escalations={ticketDetail!.escalations}
          dispatches={ticketDetail!.dispatches}
          products={ticketDetail!.products}
          asOf={NOW}
        />
        <TicketEscalations escalations={ticketDetail!.escalations} />
      </>,
      ledgers,
    );
  const ticketQueue = (ledgers: Ledgers = {}) =>
    render(<TicketWorkspace tickets={tickets} customers={customers} products={products} members={ticketMembers} escalations={escalations} asOf={NOW} />, ledgers);
  const dispatchPage = (ledgers: Ledgers = {}) => render(<DispatchRelatedRecords tickets={dispatchDetail!.tickets} escalations={dispatchDetail!.escalations} />, ledgers);

  it("with an empty decision ledger, renders cleanly without a simulated-changes notice", () => {
    expect(dashboard()).not.toContain("data-simulated-notice");
  });

  it("links escalations from tickets and dispatches to the escalation's own page", () => {
    const ticketHtml = ticketPage();
    expect(ticketHtml).toMatch(/data-escalation-link="ESC-0032"[^>]*href="\/supervisor\/ESC-0032"/);
    expect(text(ticketHtml)).toContain("Open ESC-0032");
    expect(ticketHtml).toMatch(/data-related-escalation="ESC-0032"[^>]*><a [^>]*href="\/supervisor\/ESC-0032"/);
    expect(dispatchPage()).toMatch(/data-related-escalation="ESC-0031"><a [^>]*href="\/supervisor\/ESC-0031"/);
  });

  it("resolving ESC-0032 unblocks TKT-2041 everywhere, without changing the ticket", () => {
    const escalation = decisionsOf(["ESC-0032", "resolved", "Redelivery confirmed"]);
    // Ticket page: no block, resolve available, status unchanged, escalation shown as decided with its sample status.
    const t = text(ticketPage({ escalation }));
    expect(t).toContain("Status Open Urgent");
    expect(t).not.toContain("Resolving is blocked");
    expect(t).toContain("ESC-0032 Escalation · High · 1 Dec 2026, 09:42 IST Urgent complaint from a contractor about a missed delivery. Resolved");
    // Ticket queue: the ticket's row is unchanged (still Open, same owner).
    const queue = ticketQueue({ escalation });
    expect(text(slice(queue, 'data-ticket-row="TKT-2041"'))).toContain("Open Sneha Kulkarni");
    // Dashboard notice + simulated activity feed reflect the escalation decision.
    const dash = dashboard({ escalation });
    expect(text(dash)).toContain("1 simulated escalation decision in this tab.");
    expect(buildSimulatedActivity({ stockLedger: [], escalationDecisions: escalation }).some((a) => a.title === "Escalation ESC-0032 resolved")).toBe(true);
  });

  it("deciding ESC-0031 updates the dispatch page's escalation and never changes DSP-1043 or TKT-2041", () => {
    const escalation = decisionsOf(["ESC-0031", "acknowledged", "Checking stock"]);
    const html = dispatchPage({ escalation });
    expect(text(slice(html, 'data-related-escalation="ESC-0031"', "</li>"))).toContain("Acknowledged");
    expect(html).not.toContain("Simulated · sample");
    expect(text(slice(html, 'data-related-ticket="TKT-2041"', "</li>"))).toContain("Open");
    expect(text(ticketPage({ escalation }))).toContain("Resolving is blocked until ESC-0032 is decided.");
    expect(text(dashboard({ escalation }))).toContain("1 simulated escalation decision in this tab.");
    expect(buildSimulatedActivity({ stockLedger: [], escalationDecisions: escalation }).some((a) => a.title === "Escalation ESC-0031 acknowledged")).toBe(true);
  });

  it("a ticket resolved after its escalation was decided shows consistently on the ticket page and dashboard", () => {
    const escalation = decisionsOf(["ESC-0032", "dismissed", "Customer withdrew the complaint"]);
    const resolved = recordTicketStatusChange(tickets, [], { ticketId: "TKT-2041", target: "resolved", note: "Redelivered" }, withEscalationDecisions({ members: ticketMembers, escalations, effectiveAt: NOW }, escalation));
    if (!resolved.ok) throw new Error(JSON.stringify(resolved.errors));
    const ledgers = { escalation, ticket: resolved.ledger };
    expect(text(ticketPage(ledgers))).toContain("Status Resolved Urgent");
    const dash = dashboard(ledgers);
    expect(text(dash)).toContain("1 simulated ticket update and 1 simulated escalation decision in this tab.");
  });

  it("Scope C actions (reassign, priority, internal note) keep ticket-resolution blocking intact", () => {
    const r1 = recordEscalationReassign(escalations, [], { escalationId: "ESC-0032", supervisorId: "TM-01", note: "Owner review" }, OWNER);
    if (!r1.ok) throw new Error();
    const r2 = recordEscalationPriority(escalations, r1.ledger, { escalationId: "ESC-0032", priority: "urgent", note: "Site halted" }, OWNER);
    if (!r2.ok) throw new Error();
    const r3 = recordEscalationNote(escalations, r2.ledger, { escalationId: "ESC-0032", note: "Spoke with warehouse" }, OWNER);
    if (!r3.ok) throw new Error();

    // TKT-2041 is STILL blocked from resolution because ESC-0032 is still acknowledged.
    const blocked = recordTicketStatusChange(
      tickets,
      [],
      { ticketId: "TKT-2041", target: "resolved", note: "Tried to close" },
      withEscalationDecisions({ members: ticketMembers, escalations, effectiveAt: NOW }, r3.ledger),
    );
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.errors.target?.code).toBe("target-escalation-pending");

    // Activity panel on the detail page lists all three Scope C entries.
    const detailHtml = render(
      <EscalationDetail
        escalation={byId("ESC-0032")}
        siblings={[byId("ESC-0032")]}
        tickets={[tickets[0]]}
        members={members}
        actorId={actor.id}
        asOf={NOW}
      />,
      { escalation: r3.ledger },
    );
    expect(detailHtml).toContain('data-escalation-activity=""');
    expect(text(detailHtml)).toContain("Supervisor: Rahul Deshmukh → Priya Sharma");
    expect(text(detailHtml)).toContain("Priority: High → Urgent");
    expect(text(detailHtml)).toContain("Spoke with warehouse");
    expect(text(detailHtml)).toContain("Activity (3)");
  });
});
