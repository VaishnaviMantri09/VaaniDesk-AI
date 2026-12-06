import "server-only";

import { listSessions } from "@/lib/data/assistant";
import { copy, findCopy } from "@/lib/data/sample";
import { listTeamMembers } from "@/lib/data/workspace";
import type { ArticleId } from "@/lib/domain/common";
import { type ArticleCitation, findArticleCitations, type KnowledgeArticle } from "@/lib/domain/knowledge";
import { orderArticles } from "@/lib/domain/knowledge-list";
import type { TeamMember } from "@/lib/domain/workspace";
import { knowledgeArticles } from "@/lib/mock/knowledge";

/*
 * Read-only, like every data-access function. The knowledge base has no simulated changes: no
 * session ledger, nothing in the browser edits an article.
 */

export async function listArticles(): Promise<KnowledgeArticle[]> {
  return copy(knowledgeArticles);
}

export async function getArticle(id: ArticleId): Promise<KnowledgeArticle | null> {
  return findCopy(knowledgeArticles, id);
}

export type ArticleOwner = Pick<TeamMember, "id" | "name" | "role">;

/** Another SOP, as the article page lists it. */
export type ArticleSummary = Pick<KnowledgeArticle, "id" | "title" | "summary">;

export type ArticleDetail = {
  article: KnowledgeArticle;
  /** Null when the owner's member record is unavailable. */
  owner: ArticleOwner | null;
  /** Recorded assistant messages whose simulated action cites the article, most recent first. */
  citations: ArticleCitation[];
  /** The other SOPs in the same category, in reading order (derived from the category; not curated cross-references). */
  sameCategory: ArticleSummary[];
};

/** An article with its owner, the recorded conversations that cite it and its category; null for an unknown ID. */
export async function getArticleDetail(id: ArticleId): Promise<ArticleDetail | null> {
  const article = await getArticle(id);
  if (!article) return null;
  const [members, sessions, articles] = await Promise.all([listTeamMembers(), listSessions(), listArticles()]);
  const owner = members.find((m) => m.id === article.ownerId);
  return {
    article,
    owner: owner ? { id: owner.id, name: owner.name, role: owner.role } : null,
    citations: findArticleCitations(id, sessions),
    sameCategory: orderArticles(articles.filter((a) => a.category === article.category && a.id !== id)).map(({ id, title, summary }) => ({ id, title, summary })),
  };
}
