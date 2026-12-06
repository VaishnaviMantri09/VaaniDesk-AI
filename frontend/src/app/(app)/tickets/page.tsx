import type { Metadata } from "next";

import { PageContainer } from "@/components/shared/page-container";
import { TicketWorkspace } from "@/components/tickets/ticket-workspace";
import { listCustomers } from "@/lib/data/customers";
import { listDispatches } from "@/lib/data/dispatches";
import { listProducts } from "@/lib/data/inventory";
import { getDataSnapshot } from "@/lib/data/sample";
import { listEscalations } from "@/lib/data/supervisor";
import { listTickets } from "@/lib/data/tickets";
import { listTeamMembers } from "@/lib/data/workspace";
import { appRoutes } from "@/lib/navigation";

const route = appRoutes.tickets;

export const metadata: Metadata = { title: route.title, description: route.description };

/**
 * Server component: reads the sample tickets and related records through the data layer.
 * TicketWorkspace merges created tickets from the local DemoStore and applies in-tab session updates.
 */
export default async function TicketsPage() {
  const [{ asOf }, tickets, customers, products, members, escalations, dispatches] = await Promise.all([
    getDataSnapshot(),
    listTickets(),
    listCustomers(),
    listProducts(),
    listTeamMembers(),
    listEscalations(),
    listDispatches(),
  ]);

  return (
    <PageContainer>
      <TicketWorkspace
        header={{ title: route.title }}
        tickets={tickets}
        customers={customers}
        products={products.map(({ id, name }) => ({ id, name }))}
        members={members.map(({ id, name, role, languages }) => ({ id, name, role, languages }))}
        escalations={escalations}
        asOf={asOf}
        dispatches={dispatches.map(({ id, orderRef, customerId }) => ({ id, orderRef, customerId }))}
      />
    </PageContainer>
  );
}
