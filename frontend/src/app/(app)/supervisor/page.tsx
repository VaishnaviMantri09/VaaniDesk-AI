import type { Metadata } from "next";

import { PageContainer } from "@/components/shared/page-container";
import { EscalationWorkspace } from "@/components/supervisor/escalation-workspace";
import { listSessions } from "@/lib/data/assistant";
import { listCustomers } from "@/lib/data/customers";
import { listDispatches } from "@/lib/data/dispatches";
import { getDataSnapshot } from "@/lib/data/sample";
import { listEscalations } from "@/lib/data/supervisor";
import { listTickets } from "@/lib/data/tickets";
import { getCurrentMember, listTeamMembers } from "@/lib/data/workspace";
import { appRoutes } from "@/lib/navigation";

const route = appRoutes.supervisor;

export const metadata: Metadata = { title: route.title, description: route.description };

/**
 * Server component: reads the sample escalations, linked records, and signed-in member.
 * EscalationWorkspace applies this tab's simulated decisions and Scope C session updates on top.
 */
export default async function SupervisorPage() {
  const [{ asOf }, escalations, tickets, dispatches, sessions, customers, members, actor] = await Promise.all([
    getDataSnapshot(),
    listEscalations(),
    listTickets(),
    listDispatches(),
    listSessions(),
    listCustomers(),
    listTeamMembers(),
    getCurrentMember(),
  ]);

  return (
    <PageContainer>
      <EscalationWorkspace
        header={{ title: route.title }}
        escalations={escalations}
        tickets={tickets}
        dispatches={dispatches.map(({ id, orderRef, customerId, destination }) => ({ id, orderRef, customerId, destination }))}
        sessions={sessions.map(({ id, title }) => ({ id, title }))}
        customers={customers.map(({ id, name, city }) => ({ id, name, city }))}
        members={members.map(({ id, name, role }) => ({ id, name, role }))}
        actorId={actor.id}
        asOf={asOf}
      />
    </PageContainer>
  );
}
