import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { generateStaticParams } from "@/app/(app)/knowledge/[articleId]/page";
import { ArticleBody, ArticleUsedIn } from "@/components/knowledge/article-detail";
import { getArticleDetail, listArticles } from "@/lib/data/knowledge";
import type { ArticleId } from "@/lib/domain/common";
import { sectionAnchors } from "@/lib/domain/knowledge";

const articles = await listArticles();
const ALL = articles.map((a) => a.id);

const render = (node: ReactNode) => renderToStaticMarkup(node);
const ids = (html: string, name: string) => [...html.matchAll(new RegExp(`${name}="([^"]+)"`, "g"))].map((m) => m[1]);
/** Text of a fragment as a reader meets it: tags become spaces, entities decoded, whitespace collapsed. */
const text = (html: string) =>
  html
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .replace(/\( /g, "(")
    .replace(/ \)/g, ")")
    .replace(/ ([.,:;])/g, "$1")
    .trim();

const page = async (id: ArticleId) => {
  const { article, citations } = (await getArticleDetail(id))!;
  return render(
    <>
      <ArticleBody article={article} anchors={sectionAnchors(article.sections)} />
      <ArticleUsedIn citations={citations} />
    </>,
  );
};

/** Claims a read-only, sample knowledge base must never make: invented review states, versions, edits or live AI. */
const FALSE_CLAIMS = [
  /review overdue/i,
  /up to date/i,
  /\bexpired\b/i,
  /\bstale\b/i,
  /needs review/i,
  /reviewed on/i,
  /next review/i,
  /effective (from|date)/i,
  /\bversion \d/i,
  /\bv\d+\.\d+\b/,
  /successfully/i,
  /\bsaved\b/i,
  /\bsynced\b/i,
  /\bindexed\b/i,
  /\bembedding/i,
  /vector/i,
  /\bgemini\b/i,
  /\bRAG\b/,
  /AI[- ]generated/i,
  /answered live/i,
  /\bpublished\b/i,
  /\b(edit|upload|delete|draft) (this |an |the )?SOP\b/i,
];
const expectNoFalseClaims = (html: string) => {
  const t = text(html);
  for (const claim of FALSE_CLAIMS) expect(t, String(claim)).not.toMatch(claim);
};

describe("knowledge pages", () => {
  it("prerenders a page for every sample SOP", async () => {
    expect((await generateStaticParams()).map((p) => p.articleId)).toEqual(["KB-001", "KB-002", "KB-003", "KB-004", "KB-005", "KB-006", "KB-007", "KB-008"]);
  });
});

describe("article page", () => {
  it("gives each section heading its anchor, numbered in order", async () => {
    const html = await page("KB-003");
    expect(html).toMatch(/<h2 id="standard-returns"[^>]*><span[^>]*>1\.<\/span> Standard returns<\/h2>/);
    expect(html).toMatch(/<h2 id="exceptions"[^>]*><span[^>]*>2\.<\/span> Exceptions<\/h2>/);
    expect(html).toContain('aria-labelledby="exceptions"');
  });

  it("shows every section and point of every SOP, unchanged", async () => {
    for (const a of articles) {
      const t = text(await page(a.id));
      for (const s of a.sections) {
        expect(t, a.id).toContain(s.heading);
        for (const p of s.points) expect(t, a.id).toContain(text(p.replace(/'/g, "&#x27;")));
      }
    }
  });

  it("links the sample conversation that cites KB-003 to its page", async () => {
    const html = await page("KB-003");
    expect(ids(html, "data-citation-link")).toEqual(["SES-0105"]);
    expect(html).toMatch(/<a [^>]*href="\/assistant\/SES-0105"[^>]*>Return policy for damaged MCBs<span[^>]*>Hindi<\/span><\/a>/);
    expect(text(html)).toContain("Used in sample conversations");
  });

  it("shows nothing about conversations for an SOP no conversation cites", async () => {
    for (const id of ALL.filter((x) => x !== "KB-003")) {
      const html = await page(id);
      expect(html, id).not.toContain("data-article-citations");
      expect(html, id).not.toContain("<a ");
    }
  });

  it("uses each element ID once, so every section anchor is unambiguous", async () => {
    for (const id of ALL) {
      const all = ids(await page(id), " id");
      expect(new Set(all).size, id).toBe(all.length);
      expect(all, id).not.toContain("main-content");
    }
  });

  it("has no edit, draft, approval or upload controls and makes no false claims", async () => {
    for (const id of ALL) {
      const html = await page(id);
      expect(html, id).not.toContain("<button");
      expect(html, id).not.toContain("<form");
      expectNoFalseClaims(html);
    }
  });
});
