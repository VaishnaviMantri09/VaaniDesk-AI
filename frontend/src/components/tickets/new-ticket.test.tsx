import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { StatusDoneStep, StatusReviewStep } from "@/components/dispatches/dispatch-status-dialog";
import { type DispatchLogValue, SimulationSessionProvider, useDispatchLog } from "@/components/simulation/simulation-session";
import { TicketWorkspace } from "@/components/tickets/ticket-workspace";
import type { SavedDispatchChange, SavedTicket } from "@/lib/api/operations";
import { OperationError } from "@/lib/api/operations";
import { listCustomers } from "@/lib/data/customers";
import { listDispatches } from "@/lib/data/dispatches";
import { listProducts } from "@/lib/data/inventory";
import { getDataSnapshot } from "@/lib/data/sample";
import { listEscalations } from "@/lib/data/supervisor";
import { listTickets } from "@/lib/data/tickets";
import { listTeamMembers } from "@/lib/data/workspace";
import { validateDispatchChange } from "@/lib/domain/dispatches";
import { EMPTY_TICKET_DRAFT, validateNewTicket } from "@/lib/domain/ticket-create";

const [{ asOf: NOW }, customers, members, dispatches, tickets, products, escalations] = await Promise.all([
  getDataSnapshot(),
  listCustomers(),
  listTeamMembers(),
  listDispatches(),
  listTickets(),
  listProducts(),
  listEscalations(),
]);
const CONTEXT = { members, effectiveAt: NOW };
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const noop = () => {};

const SAVED: SavedDispatchChange = {
  id: "DSC-0001",
  orderRef: "SO-0423",
  recordedAt: "2026-12-06T17:00:00+05:30",
  entry: { sequence: 1, dispatchId: "DSP-1045", previousStatus: "packed", newStatus: "in-transit", reason: null, effectiveAt: NOW, execution: "saved" },
  webhook: {
    id: "WHD-0001",
    eventId: "evt_1",
    eventType: "dispatch.status_changed",
    recordId: "DSC-0001",
    status: "delivered",
    attempts: 1,
    httpStatus: 200,
    detail: "The webhook endpoint accepted the event (HTTP 200).",
    createdAt: "2026-12-06T17:00:00+05:30",
    lastAttemptAt: "2026-12-06T17:00:00+05:30",
  },
};

describe("new ticket validation", () => {
  const ctx = { customers, members, dispatches };

  it("lists every missing essential at once", () => {
    const result = validateNewTicket(EMPTY_TICKET_DRAFT, ctx);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(Object.keys(result.errors).sort()).toEqual(["category", "customer", "subject", "summary"]);
  });

  it("normalises a valid draft and checks owner and dispatch", () => {
    const draft = { ...EMPTY_TICKET_DRAFT, customerId: "CUS-002", subject: "  Wrong   length ", summary: "90 m\ninstead of 100 m", category: "product-quality" as const };
    const ok = validateNewTicket({ ...draft, dispatchId: "DSP-1043", assigneeId: "TM-06" }, ctx);
    expect(ok).toMatchObject({ ok: true, ticket: { subject: "Wrong length", summary: "90 m instead of 100 m", dispatchId: "DSP-1043", assigneeId: "TM-06" } });
    const wrongOwner = validateNewTicket({ ...draft, assigneeId: "TM-04" }, ctx);
    expect(wrongOwner.ok ? null : wrongOwner.errors.assignee).toMatch(/support team member/);
    const otherCustomer = validateNewTicket({ ...draft, dispatchId: "DSP-1036" }, ctx);
    expect(otherCustomer.ok ? null : otherCustomer.errors.dispatch).toMatch(/different customer/);
  });
});

describe("saved dispatch logging", () => {
  it("review and done steps say the change is saved locally, with the webhook outcome", () => {
    const v = validateDispatchChange(dispatches, { dispatchId: "DSP-1045", target: "in-transit", reason: "" }, CONTEXT);
    if (!v.ok) throw new Error("expected a preview");
    const review = text(renderToStaticMarkup(<StatusReviewStep preview={v.preview} onBack={noop} onConfirm={noop} saved failure="Backend down." />));
    expect(review).toContain("Review the status change");
    expect(review).toContain("This change is saved in the VaaniDesk demo store");
    expect(review).toContain("Not saved. Backend down.");
    expect(review).toContain("Try again");
    expect(review).not.toContain("simulated");

    const done = text(renderToStaticMarkup(<StatusDoneStep change={SAVED.entry} saved={SAVED} onDone={noop} />));
    expect(done).toContain("Status change saved");
    expect(done).toContain("DSP-1045 now shows In transit . Saved as DSC-0001 in the local demo store; it stays after a reload.");
    expect(done).toContain("Generic webhook Webhook delivered");
  });

  it("the provider validates locally, then saves through the client; failures save nothing", async () => {
    const save = vi.fn(async () => SAVED);
    const failing = vi.fn(async () => Promise.reject(new OperationError(503, ["The local demo store could not be read or saved."])));
    const capture = (client: { load: () => Promise<SavedDispatchChange[]>; save: typeof save | typeof failing }) => {
      let value: DispatchLogValue | null = null;
      function Capture() {
        value = useDispatchLog();
        return null;
      }
      renderToStaticMarkup(
        <SimulationSessionProvider persistDispatches dispatchLogClient={{ load: async () => [], save: client.save }}>
          <Capture />
        </SimulationSessionProvider>,
      );
      if (!value) throw new Error("no value");
      return value as DispatchLogValue;
    };

    const log = capture({ load: async () => [], save });
    expect(log.mode).toBe("saved");
    const invalid = await log.save(dispatches, { dispatchId: "DSP-1043", target: "delivered", reason: "" }, CONTEXT);
    expect(invalid.ok).toBe(false);
    expect(save).not.toHaveBeenCalled();

    const ok = await log.save(dispatches, { dispatchId: "DSP-1045", target: "in-transit", reason: "  MH12  " }, CONTEXT);
    expect(ok).toMatchObject({ ok: true, saved: { id: "DSC-0001" } });
    expect(save).toHaveBeenCalledWith({ dispatchId: "DSP-1045", previousStatus: "packed", newStatus: "in-transit", reason: "MH12" });

    const down = await capture({ load: async () => [], save: failing }).save(dispatches, { dispatchId: "DSP-1045", target: "in-transit", reason: "" }, CONTEXT);
    expect(down).toEqual({ ok: false, failure: "The local demo store could not be read or saved." });
  });
});

describe("created tickets in the unified queue (no duplicate saved panel)", () => {
  it("merges created tickets directly into the ticket queue, like any other ticket", () => {
    const ticket = { ...tickets[0], id: "TKT-5001" as const, subject: "Wrong cable length", status: "open" as const };
    const saved: SavedTicket = {
      ticket,
      recordedAt: "2026-12-06T17:00:00+05:30",
      webhook: { ...SAVED.webhook!, status: "failed", recordId: "TKT-5001" },
    };
    const html = renderToStaticMarkup(
      <SimulationSessionProvider>
        <TicketWorkspace
          tickets={tickets}
          customers={customers}
          products={products}
          members={members}
          escalations={escalations}
          asOf={NOW}
          initialSavedTickets={[saved]}
        />
      </SimulationSessionProvider>,
    );
    const t = text(html);
    expect(html).not.toContain('id="saved-tickets-heading"');
    expect(html).toContain('data-ticket-row="TKT-5001"');
    expect(html).toContain('data-ticket-card="TKT-5001"');
    expect(t).toContain("Wrong cable length");
    expect(t).toContain("Showing 13 of 13 tickets");
  });
});
