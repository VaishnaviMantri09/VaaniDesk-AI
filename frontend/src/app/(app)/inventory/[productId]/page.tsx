import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { LiveProductRelatedRecords } from "@/components/inventory/product-related-records";
import { ProductStockPanel } from "@/components/inventory/product-stock-panel";
import { PageHeader } from "@/components/layout/page-header";
import { PageContainer } from "@/components/shared/page-container";
import { SampleDataBadge } from "@/components/shared/sample-data-badge";
import { getProduct, getProductDetail, listProducts } from "@/lib/data/inventory";
import { getDataSnapshot } from "@/lib/data/sample";
import { isProductId, PRODUCT_CATEGORY_LABELS } from "@/lib/domain/inventory";
import { formatDateTime } from "@/lib/format";
import { appRoutes } from "@/lib/navigation";

/** Every sample product is prerendered. Other IDs render on request and get the 404 page. */
export async function generateStaticParams() {
  const products = await listProducts();
  return products.map((p) => ({ productId: p.id }));
}

export async function generateMetadata({ params }: PageProps<"/inventory/[productId]">): Promise<Metadata> {
  const { productId } = await params;
  const product = isProductId(productId) ? await getProduct(productId) : null;
  if (!product) return { title: "Product not found" };
  return { title: product.name, description: `Stock, reorder level and related records for SKU ${product.sku}.` };
}

async function ProductDetailContent({ params }: { params: Promise<{ productId: string }> }) {
  const { productId } = await params;
  const [detail, { asOf }] = await Promise.all([isProductId(productId) ? getProductDetail(productId) : null, getDataSnapshot()]);
  if (!detail) notFound();
  const { product, activity, dispatchRecords, ticketRecords } = detail;

  return (
    <>
      <PageHeader
        eyebrow={`${appRoutes.inventory.title} · ${PRODUCT_CATEGORY_LABELS[product.category]}`}
        title={product.name}
        description={`SKU ${product.sku}`}
        actions={<SampleDataBadge asOf={asOf} />}
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-6">
        <div className="flex min-w-0 flex-col gap-4 lg:gap-6">
          <ProductStockPanel product={product} />
        </div>
        <section aria-labelledby="product-information-heading" className="h-fit min-w-0 rounded-xl border bg-card p-4 shadow-xs sm:p-5">
          <h2 id="product-information-heading" className="font-heading text-base font-semibold tracking-tight">
            Product information
          </h2>
          <dl className="mt-3 divide-y text-sm">
            {[
              ["SKU", <span key="sku" className="font-mono">{product.sku}</span>],
              ["Category", PRODUCT_CATEGORY_LABELS[product.category]],
              ["Unit of measure", product.unit],
              ["Product ID", <span key="id" className="font-mono">{product.id}</span>],
              [
                "Sample record updated",
                <time key="updated" dateTime={product.updatedAt}>
                  {formatDateTime(product.updatedAt)}
                </time>,
              ],
            ].map(([label, value]) => (
              <div key={String(label)} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 py-2.5">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="font-medium">{value}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>

      {/* Active dispatches and open tickets reflect this tab's simulated status changes and ticket updates. */}
      <LiveProductRelatedRecords
        productId={product.id}
        activity={activity}
        dispatchRecords={dispatchRecords}
        ticketRecords={ticketRecords}
        unit={product.unit}
        asOf={asOf}
      />
    </>
  );
}

function ProductDetailFallback() {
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

export default function ProductPage({ params }: PageProps<"/inventory/[productId]">) {
  return (
    <PageContainer>
      <Link
        href={appRoutes.inventory.href}
        className="inline-flex w-fit items-center gap-1.5 rounded-sm text-sm font-medium text-primary hover:underline hover:underline-offset-4"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        All products
      </Link>
      <Suspense fallback={<ProductDetailFallback />}>
        <ProductDetailContent params={params} />
      </Suspense>
    </PageContainer>
  );
}
