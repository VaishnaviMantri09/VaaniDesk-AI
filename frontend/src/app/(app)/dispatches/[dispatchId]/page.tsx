import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { DispatchDetail } from "@/components/dispatches/dispatch-detail";
import { DispatchRelatedRecords } from "@/components/dispatches/dispatch-related";
import { SavedDispatchView } from "@/components/dispatches/saved-dispatch-view";
import { PageHeader } from "@/components/layout/page-header";
import { CustomerCard } from "@/components/shared/customer-card";
import { PageContainer } from "@/components/shared/page-container";
import { SimulatedChangesNotice } from "@/components/simulation/simulated-changes-notice";
import { listCustomers } from "@/lib/data/customers";
import { getDispatch, getDispatchDetail, listDispatches } from "@/lib/data/dispatches";
import { listProducts } from "@/lib/data/inventory";
import { getDataSnapshot } from "@/lib/data/sample";
import { listTeamMembers } from "@/lib/data/workspace";
import { customerLabel } from "@/lib/domain/customers";
import { isDispatchId } from "@/lib/domain/dispatches";
import { appRoutes } from "@/lib/navigation";

/** Every sample dispatch is prerendered. Other dispatch-shaped IDs are checked against the local demo store. */
export async function generateStaticParams() {
  const dispatches = await listDispatches();
  return dispatches.map((d) => ({ dispatchId: d.id }));
}

export async function generateMetadata({ params }: PageProps<"/dispatches/[dispatchId]">): Promise<Metadata> {
  const { dispatchId } = await params;
  const dispatch = isDispatchId(dispatchId) ? await getDispatch(dispatchId) : null;
  if (!dispatch) return { title: isDispatchId(dispatchId) ? `Dispatch ${dispatchId}` : "Dispatch not found" };
  return { title: `Dispatch ${dispatch.id}`, description: `Status, items and related records for order ${dispatch.orderRef}.` };
}

async function DispatchDetailContent({ params }: { params: Promise<{ dispatchId: string }> }) {
  const { dispatchId } = await params;
  const [detail, { asOf }] = await Promise.all([isDispatchId(dispatchId) ? getDispatchDetail(dispatchId) : null, getDataSnapshot()]);
  if (!detail) {
    if (!isDispatchId(dispatchId)) notFound();
    const [customers, products, members] = await Promise.all([listCustomers(), listProducts(), listTeamMembers()]);
    return (
      <>
        <PageHeader title={`Dispatch ${dispatchId}`} />
        <SavedDispatchView
          dispatchId={dispatchId}
          customers={customers}
          products={products}
          members={members.map(({ id, name, role }) => ({ id, name, role }))}
          asOf={asOf}
        />
      </>
    );
  }
  const { dispatch, customer, products, assignee, tickets, escalations } = detail;

  return (
    <>
      <PageHeader
        title={`Dispatch ${dispatch.id}`}
        description={`${dispatch.orderRef} · ${customer ? customerLabel(customer) : dispatch.customerId}`}
      />

      <SimulatedChangesNotice />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-5">
        <DispatchDetail
          dispatch={dispatch}
          products={products}
          members={assignee ? [{ id: assignee.id, name: assignee.name, role: assignee.role }] : []}
          asOf={asOf}
        />
        <div className="flex min-w-0 flex-col gap-4 lg:gap-5">
          <CustomerCard customer={customer} customerId={dispatch.customerId} headingId="dispatch-customer-heading" />
          <DispatchRelatedRecords tickets={tickets} escalations={escalations} />
        </div>
      </div>
    </>
  );
}

function DispatchDetailFallback() {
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
 * Server component: reads the sample dispatch and its related records through the data layer.
 * Client parts apply saved/session status changes, stock adjustments, and ticket updates on top.
 */
export default function DispatchPage({ params }: PageProps<"/dispatches/[dispatchId]">) {
  return (
    <PageContainer>
      <Link
        href={appRoutes.dispatches.href}
        className="inline-flex w-fit items-center gap-1.5 rounded-sm text-sm font-medium text-primary hover:underline hover:underline-offset-4"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        All dispatches
      </Link>
      <Suspense fallback={<DispatchDetailFallback />}>
        <DispatchDetailContent params={params} />
      </Suspense>
    </PageContainer>
  );
}
