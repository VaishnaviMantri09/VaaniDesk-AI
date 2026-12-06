import type { AssistantActionKind, AssistantSession } from "@/lib/domain/assistant";
import { type ArticleId, type ISODateTime, LANGUAGE_CODES, type LanguageCode, type MemberId, type SessionId } from "@/lib/domain/common";
import { toEpochMs } from "@/lib/domain/time";

export const ARTICLE_CATEGORIES = [
  "dispatch",
  "returns",
  "inventory",
  "billing",
  "customer-service",
  "safety",
] as const;
export type ArticleCategory = (typeof ARTICLE_CATEGORIES)[number];

export const ARTICLE_CATEGORY_LABELS: Record<ArticleCategory, string> = {
  dispatch: "Dispatch",
  returns: "Returns",
  inventory: "Inventory",
  billing: "Billing",
  "customer-service": "Customer service",
  safety: "Safety",
};

/** Structured content: renders without a Markdown parser. */
export type ArticleSection = { heading: string; points: string[] };

/**
 * A standard operating procedure (SOP) the team and the assistant refer to. There is no status,
 * version, effective date or review date: the knowledge base shows review status as not tracked
 * rather than inventing one.
 */
export type KnowledgeArticle = {
  id: ArticleId;
  title: string;
  category: ArticleCategory;
  summary: string;
  sections: ArticleSection[];
  tags: string[];
  language: LanguageCode;
  ownerId: MemberId;
  updatedAt: ISODateTime;
};

export type KnowledgeSummary = { totalArticles: number; categories: number };

export function summarizeKnowledge(articles: readonly KnowledgeArticle[]): KnowledgeSummary {
  return {
    totalArticles: articles.length,
    categories: new Set(articles.map((a) => a.category)).size,
  };
}

/** True when `value` is shaped like an article ID ("KB-…"). Says nothing about whether it exists. */
export function isArticleId(value: string): value is ArticleId {
  return /^KB-[A-Za-z0-9-]+$/.test(value);
}

/** The languages the articles are written in, in LANGUAGE_CODES order (today only English). */
export function articleLanguages(articles: readonly Pick<KnowledgeArticle, "language">[]): LanguageCode[] {
  const used = new Set(articles.map((a) => a.language));
  return LANGUAGE_CODES.filter((code) => used.has(code));
}

/* ─── Section anchors ────────────────────────────────────────────────────────────────────────── */

/** "Standard returns" → "standard-returns": lower-case ASCII letters and digits joined by single hyphens. */
export function slugify(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * One URL fragment per section, in section order, so a section can be linked to directly
 * (/knowledge/KB-003#exceptions). Each is the heading as a slug, made unique within the article with
 * a numeric suffix ("handling-2"), or "section-N" when the heading has no letters or digits. An
 * anchor depends only on the article's own headings, so it stays the same while they do.
 */
export function sectionAnchors(sections: readonly Pick<ArticleSection, "heading">[]): string[] {
  const used = new Set<string>();
  return sections.map((section, index) => {
    const base = slugify(section.heading) || `section-${index + 1}`;
    let anchor = base;
    for (let n = 2; used.has(anchor); n++) anchor = `${base}-${n}`;
    used.add(anchor);
    return anchor;
  });
}

/* ─── Citations in recorded conversations ────────────────────────────────────────────────────── */

/** A recorded assistant message whose (simulated) action cites an SOP. Taken from sample conversations only. */
export type ArticleCitation = {
  sessionId: SessionId;
  sessionTitle: string;
  /** The team member who spoke with the assistant. */
  memberId: MemberId;
  /** The conversation's language. */
  language: LanguageCode;
  startedAt: ISODateTime;
  messageId: string;
  /** When the citing message was recorded. */
  at: ISODateTime;
  actionKind: AssistantActionKind;
  /** The recorded action summary, e.g. "Answered from the returns and replacement policy." */
  summary: string;
  /** The assistant's recorded words: as spoken, and the English rendering (null when spoken in English). */
  answer: { text: string; language: LanguageCode; translation: string | null };
};

const compareCodePoints = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Every recorded message whose action refers to the article, most recent first (session ID, then
 * message ID, break ties). These are recordings: nothing is retrieved live.
 */
export function findArticleCitations(id: ArticleId, sessions: readonly AssistantSession[]): ArticleCitation[] {
  return sessions
    .flatMap((session) =>
      session.messages.flatMap((message): ArticleCitation[] => {
        const action = message.action;
        if (!action?.refs.some((ref) => ref.kind === "knowledge" && ref.id === id)) return [];
        return [
          {
            sessionId: session.id,
            sessionTitle: session.title,
            memberId: session.memberId,
            language: session.language,
            startedAt: session.startedAt,
            messageId: message.id,
            at: message.at,
            actionKind: action.kind,
            summary: action.summary,
            answer: { text: message.text, language: message.language, translation: message.translation },
          },
        ];
      }),
    )
    .sort((a, b) => toEpochMs(b.at) - toEpochMs(a.at) || compareCodePoints(a.sessionId, b.sessionId) || compareCodePoints(a.messageId, b.messageId));
}

/** For each cited article, the number of distinct recorded conversations that cite it. Uncited articles are absent. */
export function citedConversationCounts(sessions: readonly AssistantSession[]): Record<ArticleId, number> {
  const bySession = new Map<ArticleId, Set<SessionId>>();
  for (const session of sessions) {
    for (const message of session.messages) {
      for (const ref of message.action?.refs ?? []) {
        if (ref.kind !== "knowledge") continue;
        const cited = bySession.get(ref.id) ?? new Set<SessionId>();
        cited.add(session.id);
        bySession.set(ref.id, cited);
      }
    }
  }
  return Object.fromEntries([...bySession].map(([id, cited]) => [id, cited.size]));
}
