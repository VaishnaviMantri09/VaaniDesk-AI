import type { Metadata } from "next";

import { DashboardLive } from "@/components/dashboard/dashboard-live";
import { PageContainer } from "@/components/shared/page-container";
import { listProducts } from "@/lib/data/inventory";
import { getCurrentMember, getWorkspace } from "@/lib/data/workspace";
import { appRoutes } from "@/lib/navigation";

const route = appRoutes.dashboard;

export const metadata: Metadata = { title: route.title, description: route.description };

/**
 * Server component for the Home screen: loads workspace identity, member name, and product names
 * (used to label any in-tab stock adjustments cleanly in Recent activity).
 */
export default async function DashboardPage() {
  const [products, workspace, member] = await Promise.all([listProducts(), getWorkspace(), getCurrentMember()]);
  const productNames = Object.fromEntries(products.map((p) => [p.id, p.name]));

  return (
    <PageContainer>
      <DashboardLive
        workspace={{ name: workspace.name, city: workspace.city }}
        member={{ name: member.name }}
        productNames={productNames}
      />
    </PageContainer>
  );
}
