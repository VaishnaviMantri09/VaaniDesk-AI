import type { ArticleId, MemberId } from "@/lib/domain/common";
import { searchTerms } from "@/lib/domain/inventory";
import {
  ARTICLE_CATEGORIES,
  ARTICLE_CATEGORY_LABELS,
  type ArticleCategory,
  type KnowledgeArticle,
  sectionAnchors,
} from "@/lib/domain/knowledge";
import type { TeamMember } from "@/lib/domain/workspace";

/*
 * The knowledge base list's view model: SOPs in reading order with their owners resolved to names,
 * plus search (with the matching section excerpts) and filters. Read only: nothing here changes an
 * article.
 */

export type KnowledgeMember = Pick<TeamMember, "id" | "name">;

/** The member's name, or "Unknown team member (TM-…)" when the record is unavailable. */
export function ownerName(members: readonly KnowledgeMember[], id: MemberId): string {
  return members.find((m) => m.id === id)?.name ?? `Unknown team member (${id})`;
}

export type KnowledgeRow = {
  article: KnowledgeArticle;
  /** The owner's name, or "Unknown team member (TM-…)". */
  owner: string;
  /** Section anchors, in section order (see sectionAnchors). */
  anchors: string[];
  /** Distinct recorded conversations in which the assistant cites this SOP. */
  citedIn: number;
};

const compareText = (a: string, b: string) => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
};

/**
 * Reading order: category in domain order, then title (case-insensitive), then ID. Plain code-point
 * comparison, so the order never depends on the runtime's locale data.
 */
export function compareArticles(a: KnowledgeArticle, b: KnowledgeArticle): number {
  return (
    ARTICLE_CATEGORIES.indexOf(a.category) - ARTICLE_CATEGORIES.indexOf(b.category) ||
    compareText(a.title, b.title) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

export function orderArticles(articles: readonly KnowledgeArticle[]): KnowledgeArticle[] {
  return [...articles].sort(compareArticles);
}

/** Every article as a list row, in the order given (pass orderArticles' result for reading order). */
export function describeArticles(
  articles: readonly KnowledgeArticle[],
  members: readonly KnowledgeMember[],
  citedIn: Readonly<Partial<Record<ArticleId, number>>> = {},
): KnowledgeRow[] {
  return articles.map((article) => ({
    article,
    owner: ownerName(members, article.ownerId),
    anchors: sectionAnchors(article.sections),
    citedIn: citedIn[article.id] ?? 0,
  }));
}

/** Members who own at least one article, in team order; owners without a member record after them. */
export function articleOwners(articles: readonly Pick<KnowledgeArticle, "ownerId">[], members: readonly KnowledgeMember[]): KnowledgeMember[] {
  const ids = new Set(articles.map((a) => a.ownerId));
  const known = members.filter((m) => ids.has(m.id)).map(({ id, name }) => ({ id, name }));
  const unknown = [...ids].filter((id) => !members.some((m) => m.id === id)).sort();
  return [...known, ...unknown.map((id) => ({ id, name: ownerName(members, id) }))];
}

/* ─── Search and filters ─────────────────────────────────────────────────────────────────────── */

export const KNOWLEDGE_CATEGORY_FILTERS = ["all", ...ARTICLE_CATEGORIES] as const;
export type KnowledgeCategoryFilter = (typeof KNOWLEDGE_CATEGORY_FILTERS)[number];

export const KNOWLEDGE_CATEGORY_FILTER_LABELS: Record<KnowledgeCategoryFilter, string> = {
  all: "All categories",
  ...ARTICLE_CATEGORY_LABELS,
};

/** "anyone", or one owner's ID. */
export type KnowledgeOwnerFilter = "anyone" | MemberId;

export type KnowledgeFilter = {
  /** Free text: every term must appear in the ID, title, summary, category, tags, sections or owner name. */
  query: string;
  category: KnowledgeCategoryFilter;
  owner: KnowledgeOwnerFilter;
};

export const NO_KNOWLEDGE_FILTER: KnowledgeFilter = { query: "", category: "all", owner: "anyone" };

export function isKnowledgeFiltering(filter: KnowledgeFilter): boolean {
  return searchTerms(filter.query).length > 0 || filter.category !== "all" || filter.owner !== "anyone";
}

/** Where a query matched, in display order. */
export const KNOWLEDGE_MATCH_FIELDS = ["id", "title", "summary", "category", "tags", "owner", "sections"] as const;
export type KnowledgeMatchField = (typeof KNOWLEDGE_MATCH_FIELDS)[number];

export const KNOWLEDGE_MATCH_FIELD_LABELS: Record<KnowledgeMatchField, string> = {
  id: "ID",
  title: "title",
  summary: "summary",
  category: "category",
  tags: "tags",
  owner: "owner",
  sections: "sections",
};

/** Matching points shown per section in the list; the rest are counted. */
export const EXCERPT_POINT_LIMIT = 2;

/** A section whose heading or points contain a search term. */
export type SectionExcerpt = {
  /** Position in the article, from 0. */
  index: number;
  heading: string;
  anchor: string;
  /** Points containing a term, in order, at most EXCERPT_POINT_LIMIT. Empty when only the heading matched. */
  points: string[];
  /** Further matching points in the section that are not shown. */
  morePoints: number;
};

export type KnowledgeResult = {
  row: KnowledgeRow;
  /** Fields containing at least one term; empty when there is no query. */
  matchedIn: KnowledgeMatchField[];
  /** Sections containing at least one term, in section order; empty when there is no query. */
  excerpts: SectionExcerpt[];
};

const contains = (text: string, terms: readonly string[]) => {
  const haystack = text.toLowerCase();
  return terms.some((term) => haystack.includes(term));
};

function fieldTexts(row: KnowledgeRow): Record<KnowledgeMatchField, string> {
  const { article: a } = row;
  return {
    id: a.id,
    title: a.title,
    summary: a.summary,
    // Both the stored value and its label: "customer-service" and "Customer service" each match.
    category: `${a.category} ${ARTICLE_CATEGORY_LABELS[a.category]}`,
    tags: a.tags.join(" "),
    owner: row.owner,
    sections: a.sections.flatMap((s) => [s.heading, ...s.points]).join(" "),
  };
}

/**
 * Rows matching every part of the filter, in their original order, each with where the query matched
 * and the matching section excerpts. Matching is case-insensitive and whitespace-insensitive: the query
 * splits on any whitespace and every term must appear somewhere in the article (terms may match
 * different fields). There is no ranking, so the order is always the order given.
 */
export function searchKnowledge(rows: readonly KnowledgeRow[], filter: KnowledgeFilter): KnowledgeResult[] {
  const terms = searchTerms(filter.query);
  return rows.flatMap((row): KnowledgeResult[] => {
    const { article: a } = row;
    if (filter.category !== "all" && a.category !== filter.category) return [];
    if (filter.owner !== "anyone" && a.ownerId !== filter.owner) return [];
    if (terms.length === 0) return [{ row, matchedIn: [], excerpts: [] }];

    const fields = fieldTexts(row);
    const all = KNOWLEDGE_MATCH_FIELDS.map((f) => fields[f]).join(" ").toLowerCase();
    if (!terms.every((term) => all.includes(term))) return [];

    const excerpts = a.sections.flatMap((section, index): SectionExcerpt[] => {
      const points = section.points.filter((p) => contains(p, terms));
      if (points.length === 0 && !contains(section.heading, terms)) return [];
      return [
        {
          index,
          heading: section.heading,
          anchor: row.anchors[index],
          points: points.slice(0, EXCERPT_POINT_LIMIT),
          morePoints: Math.max(0, points.length - EXCERPT_POINT_LIMIT),
        },
      ];
    });
    return [{ row, matchedIn: KNOWLEDGE_MATCH_FIELDS.filter((f) => contains(fields[f], terms)), excerpts }];
  });
}

export type KnowledgeGroup = { category: ArticleCategory; label: string; results: KnowledgeResult[] };

/** Results grouped by category in domain order, keeping their order within each group. Empty groups are left out. */
export function groupByCategory(results: readonly KnowledgeResult[]): KnowledgeGroup[] {
  return ARTICLE_CATEGORIES.flatMap((category): KnowledgeGroup[] => {
    const inGroup = results.filter((r) => r.row.article.category === category);
    return inGroup.length ? [{ category, label: ARTICLE_CATEGORY_LABELS[category], results: inGroup }] : [];
  });
}

/** True when the query contains letters outside the Latin script (for example Devanagari), which English SOPs never match. */
export function hasNonLatinLetters(query: string): boolean {
  return [...query].some((ch) => /\p{L}/u.test(ch) && !/\p{Script=Latin}/u.test(ch));
}

/* ─── Highlighting ───────────────────────────────────────────────────────────────────────────── */

export type TextSegment = { text: string; match: boolean };

/**
 * The text split into runs that do and do not match a term (case-insensitively), for highlighting.
 * Overlapping and touching matches merge into one run. Joining the runs gives back the text exactly.
 */
export function highlightTerms(text: string, terms: readonly string[]): TextSegment[] {
  const lower = text.toLowerCase();
  // Lower-casing can change the length of a few characters; offsets would no longer line up.
  if (lower.length !== text.length || text.length === 0) return text ? [{ text, match: false }] : [];
  const ranges: [number, number][] = [];
  for (const term of terms) {
    if (!term) continue;
    for (let at = lower.indexOf(term); at >= 0; at = lower.indexOf(term, at + 1)) ranges.push([at, at + term.length]);
  }
  ranges.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const merged: [number, number][] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  const segments: TextSegment[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) segments.push({ text: text.slice(cursor, start), match: false });
    segments.push({ text: text.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), match: false });
  return segments;
}
