import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { CustomerCard } from "@/components/shared/customer-card";
import { PageContainer } from "@/components/shared/page-container";
import { SimulatedChangesNotice } from "@/components/simulation/simulated-changes-notice";
import { SavedTicketView } from "@/components/tickets/saved-ticket-view";
import { TicketDetail } from "@/components/tickets/ticket-detail";
import { TicketEscalations, TicketOriginPanel } from "@/components/tickets/ticket-related";
import { listCustomers } from "@/lib/data/customers";
import { getDataSnapshot } from "@/lib/data/sample";
import { getTicket, getTicketDetail, listTickets } from "@/lib/data/tickets";
import { listTeamMembers } from "@/lib/data/workspace";
import { isTicketId } from "@/lib/domain/tickets";
import { appRoutes } from "@/lib/navigation";

/**
 * Every sample ticket is prerendered. Other ticket-shaped IDs render on request and are looked up in
 * the backend's local demo store (tickets created on /tickets); anything else gets the 404 page.
 */
export async function generateStaticParams() {
  const tickets = await listTickets();
  return tickets.map((t) => ({ ticketId: t.id }));
}

export async function generateMetadata({ params }: PageProps<"/tickets/[ticketId]">): Promise<Metadata> {
  const { ticketId } = await params;
  const ticket = isTicketId(ticketId) ? await getTicket(ticketId) : null;
  if (!ticket) return { title: isTicketId(ticketId) ? `Ticket ${ticketId}` : "Ticket not found" };
  return { title: `Ticket ${ticket.id}`, description: `${ticket.subject}: status, owner and related records.` };
}

async function TicketDetailContent({ params }: { params: Promise<{ ticketId: string }> }) {
  const { ticketId } = await params;
  const [detail, { asOf }, tickets, members] = await Promise.all([
    isTicketId(ticketId) ? getTicketDetail(ticketId) : null,
    getDataSnapshot(),
    listTickets(),
    listTeamMembers(),
  ]);
  if (!detail) {
    if (!isTicketId(ticketId)) notFound();
    const customers = await listCustomers();
    return (
      <>
        <PageHeader title={`Ticket ${ticketId}`} />
        <SavedTicketView
          ticketId={ticketId}
          customers={customers.map(({ id, name, city }) => ({ id, name, city }))}
          members={members.map(({ id, name, role, languages }) => ({ id, name, role, languages }))}
        />
      </>
    );
  }
  const { ticket, customer, dispatches, products, escalations, origin } = detail;

  return (
    <>
      <PageHeader title={`Ticket ${ticket.id}`} description={ticket.subject} />

      <SimulatedChangesNotice />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-5">
        <TicketDetail
          ticket={ticket}
          tickets={tickets}
          members={members.map(({ id, name, role, languages }) => ({ id, name, role, languages }))}
          escalations={escalations}
          dispatches={dispatches}
          products={products}
          asOf={asOf}
        />
        <div className="flex min-w-0 flex-col gap-4 lg:gap-5">
          <CustomerCard customer={customer} customerId={ticket.customerId} headingId="ticket-customer-heading" />
          <TicketEscalations escalations={escalations} />
          {origin && <TicketOriginPanel origin={origin} />}
        </div>
      </div>
    </>
  );
}

function TicketDetailFallback() {
  return (
    <div aria-hidden="true" className="flex flex-col gap-5">
      <div className="h-14 rounded-lg border bg-card" />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-5">
        <div className="h-56 rounded-lg border bg-card" />
        <div className="h-56 rounded-lg border bg-card" />
      </div>
    </div>
  );
}

/**
 * Server component: reads the sample ticket and its related records through the data layer. The
 * client parts apply this tab's simulated ticket updates, escalation decisions, dispatch status
 * changes and stock adjustments on top.
 */
export default function TicketPage({ params }: PageProps<"/tickets/[ticketId]">) {
  return (
    <PageContainer>
      <Link
        href={appRoutes.tickets.href}
        className="inline-flex w-fit items-center gap-1.5 rounded-sm text-sm font-medium text-primary hover:underline hover:underline-offset-4"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        All tickets
      </Link>
      <Suspense fallback={<TicketDetailFallback />}>
        <TicketDetailContent params={params} />
      </Suspense>
    </PageContainer>
  );
}
