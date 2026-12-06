import type { Metadata } from "next";

import { InventoryWorkspace } from "@/components/inventory/inventory-workspace";
import { PageHeader } from "@/components/layout/page-header";
import { PageContainer } from "@/components/shared/page-container";
import { listProducts } from "@/lib/data/inventory";
import { appRoutes } from "@/lib/navigation";

const route = appRoutes.inventory;

export const metadata: Metadata = { title: route.title, description: route.description };

/**
 * Server component: loads the sample products through the data layer.
 * InventoryWorkspace applies any in-tab simulated adjustments on top.
 */
export default async function InventoryPage() {
  const products = await listProducts();

  return (
    <PageContainer className="max-w-5xl">
      <PageHeader
        title={route.title}
        description="Search products, check stock status, or update quantities. Demo catalogue — adjustments stay in this browser tab."
      />
      <InventoryWorkspace products={products} />
    </PageContainer>
  );
}
