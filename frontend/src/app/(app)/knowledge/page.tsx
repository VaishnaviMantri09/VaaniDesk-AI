import type { Metadata } from "next";

import { KnowledgeBase, type SopEntry } from "@/components/knowledge/knowledge-base";
import { PageContainer } from "@/components/shared/page-container";
import { listArticles } from "@/lib/data/knowledge";
import { ARTICLE_CATEGORY_LABELS } from "@/lib/domain/knowledge";
import { orderArticles } from "@/lib/domain/knowledge-list";
import { appRoutes } from "@/lib/navigation";

const route = appRoutes.knowledge;

export const metadata: Metadata = { title: route.title, description: route.description };

/**
 * Server component: reads the sample SOPs through the data layer. The client list adds the files
 * uploaded to the local backend, the Upload button and the question box.
 */
export default async function KnowledgePage() {
  const articles = orderArticles(await listArticles());
  const sops: SopEntry[] = articles.map((a) => ({
    id: a.id,
    title: a.title,
    keywords: [a.id, a.title, a.summary, ARTICLE_CATEGORY_LABELS[a.category], ...a.tags].join(" "),
  }));

  return (
    <PageContainer className="max-w-5xl">
      <KnowledgeBase title={route.title} description={route.description} sops={sops} />
    </PageContainer>
  );
}
