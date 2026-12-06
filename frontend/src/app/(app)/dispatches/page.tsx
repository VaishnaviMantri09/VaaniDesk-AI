import type { Metadata } from "next";

import { DispatchWorkspace } from "@/components/dispatches/dispatch-workspace";
import { PageContainer } from "@/components/shared/page-container";
import { listCustomers } from "@/lib/data/customers";
import { listDispatches } from "@/lib/data/dispatches";
import { listProducts } from "@/lib/data/inventory";
import { getDataSnapshot } from "@/lib/data/sample";
import { listTeamMembers } from "@/lib/data/workspace";
import { appRoutes } from "@/lib/navigation";

const route = appRoutes.dispatches;

export const metadata: Metadata = { title: route.title, description: route.description };

/**
 * Server component: reads the sample dispatches and related records through the data layer.
 * DispatchWorkspace merges newly created dispatches and saved status changes from the local DemoStore.
 */
export default async function DispatchesPage() {
  const [{ asOf }, dispatches, customers, products, members] = await Promise.all([
    getDataSnapshot(),
    listDispatches(),
    listCustomers(),
    listProducts(),
    listTeamMembers(),
  ]);

  return (
    <PageContainer>
      <DispatchWorkspace
        header={{ title: route.title }}
        dispatches={dispatches}
        customers={customers}
        products={products}
        members={members.map(({ id, name, role }) => ({ id, name, role }))}
        asOf={asOf}
      />
    </PageContainer>
  );
}
