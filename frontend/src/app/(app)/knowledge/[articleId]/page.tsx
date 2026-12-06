import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { ArticleBody, ArticleUsedIn } from "@/components/knowledge/article-detail";
import { PageHeader } from "@/components/layout/page-header";
import { PageContainer } from "@/components/shared/page-container";
import { getArticle, getArticleDetail, listArticles } from "@/lib/data/knowledge";
import { ARTICLE_CATEGORY_LABELS, isArticleId, sectionAnchors } from "@/lib/domain/knowledge";
import { formatDateTime } from "@/lib/format";
import { appRoutes } from "@/lib/navigation";

/** Every sample SOP is prerendered. Other IDs render on request and get the 404 page. */
export async function generateStaticParams() {
  const articles = await listArticles();
  return articles.map((a) => ({ articleId: a.id }));
}

export async function generateMetadata({ params }: PageProps<"/knowledge/[articleId]">): Promise<Metadata> {
  const { articleId } = await params;
  const article = isArticleId(articleId) ? await getArticle(articleId) : null;
  if (!article) return { title: "SOP not found" };
  return { title: `${article.title} (${article.id})`, description: article.summary };
}

async function ArticleDetailContent({ params }: { params: Promise<{ articleId: string }> }) {
  const { articleId } = await params;
  const detail = isArticleId(articleId) ? await getArticleDetail(articleId) : null;
  if (!detail) notFound();
  const { article, owner, citations } = detail;

  return (
    <>
      <PageHeader
        eyebrow={[ARTICLE_CATEGORY_LABELS[article.category], owner?.name, `Updated ${formatDateTime(article.updatedAt)}`].filter(Boolean).join(" · ")}
        title={article.title}
        description={article.summary}
      />
      <ArticleBody article={article} anchors={sectionAnchors(article.sections)} />
      <ArticleUsedIn citations={citations} />
    </>
  );
}

function ArticleDetailFallback() {
  return (
    <div aria-hidden="true" className="flex flex-col gap-6">
      <div className="h-16 rounded-xl border bg-card shadow-xs" />
      <div className="h-56 rounded-xl border bg-card shadow-xs" />
    </div>
  );
}

/** Server component: the sample SOP, its owner and the sample conversations that cite it. Read only. */
export default function ArticlePage({ params }: PageProps<"/knowledge/[articleId]">) {
  return (
    <PageContainer className="max-w-4xl">
      <Link
        href={appRoutes.knowledge.href}
        className="inline-flex w-fit items-center gap-1.5 rounded-sm text-sm font-medium text-primary hover:underline hover:underline-offset-4"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        Knowledge Base
      </Link>
      <Suspense fallback={<ArticleDetailFallback />}>
        <ArticleDetailContent params={params} />
      </Suspense>
    </PageContainer>
  );
}
