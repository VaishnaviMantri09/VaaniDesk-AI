import { describe, expect, it } from "vitest";

import { listSessions } from "@/lib/data/assistant";
import { listArticles } from "@/lib/data/knowledge";
import { listTeamMembers } from "@/lib/data/workspace";
import type { AssistantSession } from "@/lib/domain/assistant";
import {
  ARTICLE_CATEGORIES,
  ARTICLE_CATEGORY_LABELS,
  articleLanguages,
  citedConversationCounts,
  findArticleCitations,
  isArticleId,
  type KnowledgeArticle,
  sectionAnchors,
  slugify,
} from "@/lib/domain/knowledge";
import {
  articleOwners,
  describeArticles,
  EXCERPT_POINT_LIMIT,
  groupByCategory,
  hasNonLatinLetters,
  highlightTerms,
  isKnowledgeFiltering,
  KNOWLEDGE_CATEGORY_FILTER_LABELS,
  KNOWLEDGE_CATEGORY_FILTERS,
  type KnowledgeFilter,
  NO_KNOWLEDGE_FILTER,
  orderArticles,
  ownerName,
  searchKnowledge,
} from "@/lib/domain/knowledge-list";
import { knowledgeHref, knowledgeSectionHref, RECORD_ROUTES, recordHref } from "@/lib/navigation";

const [articles, sessions, team] = await Promise.all([listArticles(), listSessions(), listTeamMembers()]);
const members = team.map(({ id, name }) => ({ id, name }));
const rows = describeArticles(orderArticles(articles), members, citedConversationCounts(sessions));
const search = (filter: Partial<KnowledgeFilter>) => searchKnowledge(rows, { ...NO_KNOWLEDGE_FILTER, ...filter });
const ids = (filter: Partial<KnowledgeFilter>) => search(filter).map((r) => r.row.article.id);

/** Reading order worked out by hand: categories in domain order, then title, then ID. */
const READING_ORDER = ["KB-001", "KB-002", "KB-003", "KB-004", "KB-008", "KB-005", "KB-006", "KB-007"];

const article = (overrides: Partial<KnowledgeArticle> = {}): KnowledgeArticle => ({
  id: "KB-T01",
  title: "Test SOP",
  category: "dispatch",
  summary: "Summary",
  sections: [{ heading: "Steps", points: ["One"] }],
  tags: [],
  language: "en-IN",
  ownerId: "TM-01",
  updatedAt: "2026-11-01T10:00:00+05:30",
  ...overrides,
});

describe("knowledge vocabulary", () => {
  it("labels every category, and the category filter offers all of them after 'All categories'", () => {
    expect(Object.keys(ARTICLE_CATEGORY_LABELS)).toEqual([...ARTICLE_CATEGORIES]);
    expect(ARTICLE_CATEGORY_LABELS["customer-service"]).toBe("Customer service");
    expect(KNOWLEDGE_CATEGORY_FILTERS).toEqual(["all", ...ARTICLE_CATEGORIES]);
    expect(KNOWLEDGE_CATEGORY_FILTER_LABELS.all).toBe("All categories");
  });

  it("recognises article IDs by shape only", () => {
    for (const id of ["KB-003", "KB-999", "KB-T01"]) expect(isArticleId(id), id).toBe(true);
    for (const id of ["KB-", "kb-003", "KB-003/x", "KB-003#exceptions", "TKT-2041", "", " KB-003"]) expect(isArticleId(id), id).toBe(false);
  });

  it("reports the languages the SOPs are written in: English only today", () => {
    expect(articleLanguages(articles)).toEqual(["en-IN"]);
    expect(articleLanguages([{ language: "mr-IN" }, { language: "en-IN" }, { language: "mr-IN" }])).toEqual(["en-IN", "mr-IN"]);
    expect(articleLanguages([])).toEqual([]);
  });

  it("links an SOP and its sections to the article page", () => {
    expect(knowledgeHref("KB-003")).toBe("/knowledge/KB-003");
    expect(knowledgeSectionHref("KB-003", "exceptions")).toBe("/knowledge/KB-003#exceptions");
    expect(recordHref({ kind: "knowledge", id: "KB-003" })).toBe("/knowledge/KB-003");
    expect(RECORD_ROUTES.knowledge.href).toBe("/knowledge");
    expect(recordHref({ kind: "assistant-session", id: "SES-0105" })).toBe("/assistant");
  });
});

describe("section anchors", () => {
  it("turns headings into lower-case hyphenated slugs", () => {
    expect(slugify("Standard returns")).toBe("standard-returns");
    expect(slugify("  Before   packing! ")).toBe("before-packing");
    expect(slugify("Crème brûlée")).toBe("creme-brulee");
    expect(slugify("Refunds above ₹25,000")).toBe("refunds-above-25-000");
    expect(slugify("हिन्दी")).toBe("");
  });

  it("makes anchors unique within an article and falls back to the section number", () => {
    expect(sectionAnchors([{ heading: "Handling" }, { heading: "Handling" }, { heading: "!!!" }, { heading: "Handling 2" }])).toEqual([
      "handling",
      "handling-2",
      "section-3",
      "handling-2-2",
    ]);
    expect(sectionAnchors([])).toEqual([]);
  });

  it("gives every sample SOP one unique, stable anchor per section", () => {
    const anchors = Object.fromEntries(articles.map((a) => [a.id, sectionAnchors(a.sections)]));
    expect(anchors).toEqual({
      "KB-001": ["before-packing", "loading"],
      "KB-002": ["communicate-early", "when-to-escalate"],
      "KB-003": ["standard-returns", "exceptions"],
      "KB-004": ["reorder-triggers", "open-orders"],
      "KB-005": ["invoice-corrections", "credit-notes"],
      "KB-006": ["response-times", "escalation-owners"],
      "KB-007": ["testing-products", "handling"],
      "KB-008": ["quoting", "approvals"],
    });
    for (const a of articles) {
      const list = sectionAnchors(a.sections);
      expect(new Set(list).size, a.id).toBe(a.sections.length);
      expect(sectionAnchors(structuredClone(a.sections)), a.id).toEqual(list);
      for (const anchor of list) expect(anchor, a.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });
});

describe("knowledge list rows and order", () => {
  it("orders SOPs by category in domain order, then title, then ID", () => {
    expect(orderArticles(articles).map((a) => a.id)).toEqual(READING_ORDER);
    expect(rows.map((r) => r.article.id)).toEqual(READING_ORDER);
  });

  it("breaks ties case-insensitively by title and then by ID, whatever the input order", () => {
    const tied = [
      article({ id: "KB-T03", title: "beta" }),
      article({ id: "KB-T02", title: "Alpha" }),
      article({ id: "KB-T01", title: "Beta" }),
      article({ id: "KB-T04", title: "Alpha", category: "safety" }),
    ];
    expect(orderArticles(tied).map((a) => a.id)).toEqual(["KB-T02", "KB-T01", "KB-T03", "KB-T04"]);
    expect(orderArticles([...tied].reverse()).map((a) => a.id)).toEqual(["KB-T02", "KB-T01", "KB-T03", "KB-T04"]);
  });

  it("does not reorder or change the input", () => {
    const input = structuredClone(articles);
    orderArticles(input);
    describeArticles(input, members);
    expect(input).toEqual(articles);
  });

  it("resolves owners to names, with a labelled placeholder for an unknown member", () => {
    expect(rows.map((r) => [r.article.id, r.owner])).toEqual([
      ["KB-001", "Rahul Deshmukh"],
      ["KB-002", "Rahul Deshmukh"],
      ["KB-003", "Priya Sharma"],
      ["KB-004", "Sunil Jadhav"],
      ["KB-008", "Priya Sharma"],
      ["KB-005", "Priya Sharma"],
      ["KB-006", "Rahul Deshmukh"],
      ["KB-007", "Sunil Jadhav"],
    ]);
    expect(describeArticles([article({ ownerId: "TM-99" })], members)[0].owner).toBe("Unknown team member (TM-99)");
    expect(ownerName([], "TM-01")).toBe("Unknown team member (TM-01)");
  });

  it("counts recorded conversations that cite each SOP: only KB-003, in SES-0105", () => {
    expect(rows.filter((r) => r.citedIn > 0).map((r) => [r.article.id, r.citedIn])).toEqual([["KB-003", 1]]);
  });

  it("offers each owner once, in team order, with unknown owners last", () => {
    expect(articleOwners(articles, members)).toEqual([
      { id: "TM-01", name: "Priya Sharma" },
      { id: "TM-02", name: "Rahul Deshmukh" },
      { id: "TM-03", name: "Sunil Jadhav" },
    ]);
    expect(articleOwners([...articles, article({ ownerId: "TM-99" })], members).at(-1)).toEqual({ id: "TM-99", name: "Unknown team member (TM-99)" });
  });

  it("groups results by category in domain order, leaving out empty categories", () => {
    expect(groupByCategory(search({})).map((g) => [g.label, g.results.map((r) => r.row.article.id)])).toEqual([
      ["Dispatch", ["KB-001", "KB-002"]],
      ["Returns", ["KB-003"]],
      ["Inventory", ["KB-004"]],
      ["Billing", ["KB-008", "KB-005"]],
      ["Customer service", ["KB-006"]],
      ["Safety", ["KB-007"]],
    ]);
    expect(groupByCategory(search({ owner: "TM-03" })).map((g) => g.category)).toEqual(["inventory", "safety"]);
    expect(groupByCategory([])).toEqual([]);
  });
});

describe("knowledge search", () => {
  it("returns every SOP, in reading order and without excerpts, when nothing is filtered", () => {
    const all = search({});
    expect(all.map((r) => r.row.article.id)).toEqual(READING_ORDER);
    expect(all.every((r) => r.matchedIn.length === 0 && r.excerpts.length === 0)).toBe(true);
    expect(isKnowledgeFiltering(NO_KNOWLEDGE_FILTER)).toBe(false);
    expect(isKnowledgeFiltering({ ...NO_KNOWLEDGE_FILTER, query: "   " })).toBe(false);
    expect(isKnowledgeFiltering({ ...NO_KNOWLEDGE_FILTER, query: "x" })).toBe(true);
    expect(isKnowledgeFiltering({ ...NO_KNOWLEDGE_FILTER, category: "billing" })).toBe(true);
    expect(isKnowledgeFiltering({ ...NO_KNOWLEDGE_FILTER, owner: "TM-01" })).toBe(true);
  });

  it.each([
    ["ID", "KB-003", ["KB-003"], ["id"]],
    ["title", "checklist", ["KB-001"], ["title"]],
    ["summary", "has missed", ["KB-002"], ["summary"]],
    ["category label", "inventory", ["KB-004"], ["category"]],
    ["category value", "customer-service", ["KB-006"], ["category"]],
    ["tags", "bulk-orders", ["KB-008"], ["tags"]],
    ["section heading", "triggers", ["KB-004"], ["sections"]],
    ["section point", "trolley", ["KB-007"], ["sections"]],
    ["owner name", "sunil", ["KB-004", "KB-007"], ["owner"]],
  ])("searches the %s", (_field, query, expected, matchedIn) => {
    const results = search({ query });
    expect(results.map((r) => r.row.article.id)).toEqual(expected);
    for (const r of results) expect(r.matchedIn).toEqual(matchedIn);
  });

  it("matches a two-word category label like any other text", () => {
    expect(ids({ query: "Customer Service" })).toEqual(["KB-006"]);
    expect(search({ query: "customer service" })[0].matchedIn).toEqual(["title", "category", "tags"]);
  });

  it("ignores case and extra whitespace", () => {
    expect(ids({ query: "  PRIYA   " })).toEqual(["KB-003", "KB-008", "KB-005"]);
    expect(ids({ query: "Owner\tAPPROVAL\n" })).toEqual(ids({ query: "owner approval" }));
  });

  it("requires every term, but each term may match a different field", () => {
    expect(ids({ query: "owner approval" })).toEqual(["KB-003", "KB-008", "KB-005"]);
    expect(ids({ query: "returns priya" })).toEqual(["KB-003"]);
    expect(search({ query: "returns priya" })[0].matchedIn).toEqual(["title", "category", "tags", "owner", "sections"]);
    expect(ids({ query: "returns sunil" })).toEqual([]);
  });

  it("matches parts of words, so 'return' also finds the linked return in KB-005", () => {
    expect(ids({ query: "returns" })).toEqual(["KB-003"]);
    expect(ids({ query: "return" })).toEqual(["KB-003", "KB-005"]);
    expect(ids({ query: "kb-00" })).toEqual(READING_ORDER);
    expect(ids({ query: "25,000" })).toEqual(["KB-003", "KB-005"]);
  });

  it("finds nothing for a Hindi or Marathi query: every SOP is in English", () => {
    for (const query of ["रिटर्न", "परतावा धोरण", "वापसी"]) {
      expect(ids({ query }), query).toEqual([]);
      expect(hasNonLatinLetters(query), query).toBe(true);
    }
    for (const query of ["returns", "credit-note 25,000", "Crème", "", "  "]) expect(hasNonLatinLetters(query), query).toBe(false);
    expect(hasNonLatinLetters("returns वापसी")).toBe(true);
  });

  it("shows the matching sections with their matching points as excerpts", () => {
    const [kb003] = search({ query: "returns" });
    expect(kb003.excerpts).toEqual([
      { index: 0, heading: "Standard returns", anchor: "standard-returns", points: [], morePoints: 0 },
      { index: 1, heading: "Exceptions", anchor: "exceptions", points: ["Returns outside the 7-day window need supervisor approval."], morePoints: 0 },
    ]);
    expect(kb003.matchedIn).toEqual(["title", "category", "tags", "sections"]);
  });

  it(`shows at most ${EXCERPT_POINT_LIMIT} matching points per section and counts the rest`, () => {
    const results = search({ query: "escalate" });
    expect(results.map((r) => r.row.article.id)).toEqual(["KB-002", "KB-006"]);
    expect(results[0].excerpts).toEqual([
      {
        index: 1,
        heading: "When to escalate",
        anchor: "when-to-escalate",
        points: ["Escalate to the operations manager when a delay exceeds four hours.", "Escalate immediately when a contractor's site work is waiting on the delivery."],
        morePoints: 1,
      },
    ]);
    expect(results[1].excerpts.map((e) => [e.anchor, e.points.length, e.morePoints])).toEqual([["response-times", 1, 0]]);
  });

  it("has no excerpt when only fields outside the sections matched", () => {
    const results = search({ query: "priya" });
    expect(results.every((r) => r.excerpts.length === 0 && r.matchedIn.join() === "owner")).toBe(true);
  });

  it("filters by category and by owner, alone and combined with each other and the query", () => {
    expect(ids({ category: "billing" })).toEqual(["KB-008", "KB-005"]);
    expect(ids({ category: "returns" })).toEqual(["KB-003"]);
    expect(ids({ owner: "TM-02" })).toEqual(["KB-001", "KB-002", "KB-006"]);
    expect(ids({ category: "billing", owner: "TM-01" })).toEqual(["KB-008", "KB-005"]);
    expect(ids({ category: "billing", owner: "TM-02" })).toEqual([]);
    expect(ids({ category: "billing", query: "bulk" })).toEqual(["KB-008"]);
    expect(ids({ owner: "TM-02", query: "escalate" })).toEqual(["KB-002", "KB-006"]);
    expect(ids({ owner: "TM-03", query: "escalate" })).toEqual([]);
    for (const category of ARTICLE_CATEGORIES) {
      expect(ids({ category }), category).toEqual(READING_ORDER.filter((id) => articles.find((a) => a.id === id)!.category === category));
    }
  });

  it("keeps the order it is given (no ranking)", () => {
    const reversed = [...rows].reverse();
    expect(searchKnowledge(reversed, { ...NO_KNOWLEDGE_FILTER, query: "approval" }).map((r) => r.row.article.id)).toEqual(
      ids({ query: "approval" }).reverse(),
    );
  });
});

describe("highlighting", () => {
  const join = (segments: { text: string }[]) => segments.map((s) => s.text).join("");

  it("marks every case-insensitive occurrence and gives back the text exactly", () => {
    const text = "Returns outside the 7-day window need supervisor approval.";
    const segments = highlightTerms(text, ["returns", "out"]);
    expect(segments).toEqual([
      { text: "Returns", match: true },
      { text: " ", match: false },
      { text: "out", match: true },
      { text: "side the 7-day window need supervisor approval.", match: false },
    ]);
    expect(join(segments)).toBe(text);
  });

  it("merges overlapping and touching matches", () => {
    expect(highlightTerms("aaa", ["aa"])).toEqual([{ text: "aaa", match: true }]);
    expect(highlightTerms("abcd", ["ab", "cd"])).toEqual([{ text: "abcd", match: true }]);
    expect(highlightTerms("credit notes", ["credit", "dit no"])).toEqual([{ text: "credit no", match: true }, { text: "tes", match: false }]);
  });

  it("leaves text unmarked when nothing matches, and handles empty input", () => {
    expect(highlightTerms("Loading", ["x"])).toEqual([{ text: "Loading", match: false }]);
    expect(highlightTerms("Loading", [])).toEqual([{ text: "Loading", match: false }]);
    expect(highlightTerms("", ["x"])).toEqual([]);
  });

  it("does not highlight when lower-casing changes the text length", () => {
    expect(highlightTerms("İstanbul returns", ["returns"])).toEqual([{ text: "İstanbul returns", match: false }]);
  });

  it("round-trips every section point for a range of queries", () => {
    for (const query of ["return", "the", "e", "owner approval", "7-day"]) {
      const terms = query.split(" ");
      for (const a of articles) for (const s of a.sections) for (const p of s.points) expect(join(highlightTerms(p, terms))).toBe(p);
    }
  });
});

describe("citations from recorded conversations", () => {
  it("finds the one recorded citation: SES-0105 answering from KB-003", () => {
    expect(findArticleCitations("KB-003", sessions)).toEqual([
      {
        sessionId: "SES-0105",
        sessionTitle: "Return policy for damaged MCBs",
        memberId: "TM-02",
        language: "hi-IN",
        startedAt: "2026-12-01T10:02:00+05:30",
        messageId: "SES-0105-2",
        at: "2026-12-01T10:02:12+05:30",
        actionKind: "knowledge-answer",
        summary: "Answered from the returns and replacement policy.",
        answer: {
          text: sessions.find((s) => s.id === "SES-0105")!.messages[1].text,
          language: "hi-IN",
          translation:
            "Under the returns policy (KB-003), damaged goods can be returned within 7 days of delivery with the invoice. Returns after 7 days need a supervisor's approval.",
        },
      },
    ]);
    for (const a of articles.filter((x) => x.id !== "KB-003")) expect(findArticleCitations(a.id, sessions), a.id).toEqual([]);
    expect(citedConversationCounts(sessions)).toEqual({ "KB-003": 1 });
  });

  it("lists citations most recent first and counts each conversation once", () => {
    const message = (id: string, at: string, refs: { kind: "knowledge"; id: `KB-${string}` }[]) => ({
      id,
      role: "assistant" as const,
      language: "en-IN" as const,
      text: id,
      translation: null,
      at,
      action: { kind: "knowledge-answer" as const, refs, summary: id, execution: "simulated" as const },
    });
    const session = (id: `SES-${string}`, messages: ReturnType<typeof message>[]): AssistantSession => ({
      id,
      memberId: "TM-01",
      title: id,
      language: "en-IN",
      channel: "voice",
      startedAt: "2026-12-01T09:00:00+05:30",
      endedAt: "2026-12-01T09:30:00+05:30",
      outcome: "resolved",
      messages,
    });
    const fixtures = [
      session("SES-T1", [message("T1-1", "2026-12-01T09:01:00+05:30", [{ kind: "knowledge", id: "KB-T01" }]), message("T1-2", "2026-12-01T09:05:00+05:30", [{ kind: "knowledge", id: "KB-T01" }])]),
      // Same instant written in UTC: ties break by session ID.
      session("SES-T0", [message("T0-1", "2026-12-01T03:35:00Z", [{ kind: "knowledge", id: "KB-T01" }, { kind: "knowledge", id: "KB-T02" }])]),
    ];
    expect(findArticleCitations("KB-T01", fixtures).map((c) => c.messageId)).toEqual(["T0-1", "T1-2", "T1-1"]);
    expect(citedConversationCounts(fixtures)).toEqual({ "KB-T01": 2, "KB-T02": 1 });
  });
});
