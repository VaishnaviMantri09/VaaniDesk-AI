import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { CustomerCard } from "@/components/shared/customer-card";
import { PageContainer } from "@/components/shared/page-container";
import { SimulatedChangesNotice } from "@/components/simulation/simulated-changes-notice";
import { EscalationDetail } from "@/components/supervisor/escalation-detail";
import { EscalationSource } from "@/components/supervisor/escalation-source";
import { getDataSnapshot } from "@/lib/data/sample";
import { getEscalation, getEscalationDetail, listEscalations } from "@/lib/data/supervisor";
import { getCurrentMember, listTeamMembers } from "@/lib/data/workspace";
import { isEscalationId } from "@/lib/domain/supervisor";
import { appRoutes } from "@/lib/navigation";

/** Every sample escalation is prerendered. Other IDs render on request and get the 404 page. */
export async function generateStaticParams() {
  const escalations = await listEscalations();
  return escalations.map((e) => ({ escalationId: e.id }));
}

export async function generateMetadata({ params }: PageProps<"/supervisor/[escalationId]">): Promise<Metadata> {
  const { escalationId } = await params;
  const escalation = isEscalationId(escalationId) ? await getEscalation(escalationId) : null;
  if (!escalation) return { title: "Escalation not found" };
  return { title: `Escalation ${escalation.id}`, description: `${escalation.reason} Status, who decides it and what it blocks.` };
}

async function EscalationDetailContent({ params }: { params: Promise<{ escalationId: string }> }) {
  const { escalationId } = await params;
  const [detail, { asOf }, members, actor] = await Promise.all([
    isEscalationId(escalationId) ? getEscalationDetail(escalationId) : null,
    getDataSnapshot(),
    listTeamMembers(),
    getCurrentMember(),
  ]);
  if (!detail) notFound();
  const { escalation, source, siblings } = detail;
  const team = members.map(({ id, name, role }) => ({ id, name, role }));
  const customer = source.kind === "ticket" || source.kind === "dispatch" ? source.customer : null;
  const record = source.kind === "ticket" ? source.ticket : source.kind === "dispatch" ? source.dispatch : null;

  return (
    <>
      <PageHeader title={`Escalation ${escalation.id}`} description={escalation.reason} />

      <SimulatedChangesNotice />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-6">
        <EscalationDetail
          escalation={escalation}
          siblings={siblings}
          tickets={source.kind === "ticket" && source.ticket ? [source.ticket] : []}
          members={team}
          actorId={actor.id}
          asOf={asOf}
        />
        <div className="flex min-w-0 flex-col gap-4 lg:gap-6">
          <EscalationSource escalation={escalation} siblings={siblings} source={source} members={team} asOf={asOf} />
          {record && <CustomerCard customer={customer} customerId={record.customerId} headingId="escalation-customer-heading" />}
        </div>
      </div>
    </>
  );
}

function EscalationDetailFallback() {
  return (
    <div aria-hidden="true" className="flex flex-col gap-6">
      <div className="h-16 rounded-xl border bg-card shadow-xs" />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-6">
        <div className="h-56 rounded-xl border bg-card shadow-xs" />
        <div className="h-56 rounded-xl border bg-card shadow-xs" />
      </div>
    </div>
  );
}

/**
 * Server component: reads the sample escalation, the record it was raised from, the team and the
 * signed-in member through the data layer. The client parts apply this tab's simulated decisions,
 * ticket updates and dispatch status changes on top.
 */
export default function EscalationPage({ params }: PageProps<"/supervisor/[escalationId]">) {
  return (
    <PageContainer>
      <Link
        href={appRoutes.supervisor.href}
        className="inline-flex w-fit items-center gap-1.5 rounded-sm text-sm font-medium text-primary hover:underline hover:underline-offset-4"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        All escalations
      </Link>
      <Suspense fallback={<EscalationDetailFallback />}>
        <EscalationDetailContent params={params} />
      </Suspense>
    </PageContainer>
  );
}
