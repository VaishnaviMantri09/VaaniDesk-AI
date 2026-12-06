import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { describeFailure, PassageView, ProblemNotice, SearchAnswer } from "@/components/knowledge/ask-documents";
import { fileType, KnowledgeBase, type SopEntry } from "@/components/knowledge/knowledge-base";
import type { DocumentPassage } from "@/lib/api/knowledge";

const render = (node: ReactNode) => renderToStaticMarkup(node);
/** Text as a reader meets it: tags become spaces, entities decoded, whitespace collapsed. */
const text = (html: string) =>
  html
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .replace(/ ([.,:;])(?=\s|$)/g, "$1")
    .trim();
/** Each button's opening-tag attributes and its text, in document order. */
const buttons = (html: string) => [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map((m) => ({ attrs: m[1], label: text(m[2]) }));

const samplePassage: DocumentPassage = {
  article_id: "KB-003",
  article_title: "Returns and replacement policy",
  section_heading: "Exceptions",
  section_anchor: "exceptions",
  points: ["Returns outside the 7-day window need supervisor approval.", "Damaged items <b>must</b> be photographed & logged."],
  link: "/knowledge/KB-003#exceptions",
  source: "knowledge_base",
  file_name: null,
};

const uploadedPassage: DocumentPassage = {
  article_id: "DOC-0001",
  article_title: "Warranty claims",
  section_heading: "Claims",
  section_anchor: "claims",
  points: ["Claims need the original invoice."],
  link: null,
  source: "uploaded",
  file_name: "warranty.md",
};

/** Words this panel must never use about itself. */
const FALSE_CLAIMS = [/\bRAG\b/, /AI[- ]generated/i, /\bgenerated\b/i, /\bgemini\b/i, /\bembedding/i, /vector/i, /\bindexed\b/i, /successfully/i, /\bsaved\b/i, /\bsynced\b/i];
const expectNoFalseClaims = (html: string) => {
  for (const claim of FALSE_CLAIMS) expect(text(html), String(claim)).not.toMatch(claim);
};

const sops: SopEntry[] = [
  { id: "KB-003", title: "Returns and replacement policy", keywords: "KB-003 Returns and replacement policy returns" },
  { id: "KB-005", title: "Credit notes", keywords: "KB-005 Credit notes billing" },
];

describe("knowledge base page", () => {
  // Server render: uploads are only fetched in the browser, so the list shows the sample SOPs.
  const html = render(<KnowledgeBase title="Knowledge Base" description="The policies the assistant draws on." sops={sops} />);

  it("has one title, an Upload button and a file input limited to text and Markdown", () => {
    expect(html.match(/<h1[^>]*>Knowledge Base<\/h1>/)).not.toBeNull();
    expect(html).toMatch(/<button[^>]*data-upload-button=""[^>]*>.*Upload<\/button>/);
    expect(html).toMatch(/<input type="file" accept=".md,.markdown,.txt,text\/markdown,text\/plain"[^>]*aria-label="Upload a text or Markdown file"/);
  });

  it("lists each document with its name, type, status and a View action", () => {
    expect([...html.matchAll(/data-document-row="([^"]+)"/g)].map((m) => m[1])).toEqual(["KB-003", "KB-005"]);
    expect([...html.matchAll(/<th scope="col"[^>]*>(.*?)<\/th>/g)].map((m) => text(m[1]))).toEqual(["Name", "Type", "Status", "Actions"]);
    const row = text(html.slice(html.indexOf('data-document-row="KB-003"'), html.indexOf("</tr>", html.indexOf('data-document-row="KB-003"'))));
    expect(row).toContain("Returns and replacement policy SOP Sample View");
    const link = html.match(/<a [^>]*href="\/knowledge\/KB-003"[^>]*>View<\/a>/)?.[0] ?? "";
    expect(link).toContain('aria-label="View Returns and replacement policy"');
    expect(text(html)).toContain("Loading uploaded files…");
  });

  it("has a labelled question box and live regions, and no alerts before anything happens", () => {
    expect(html).toMatch(/<label for="[^"]+" class="sr-only">Question<\/label><input id="[^"]+" type="text"[^>]*maxLength="300"/);
    expect(buttons(html).map((b) => b.label)).toEqual(["Upload", "Ask"]);
    expect(html).toMatch(/<div role="status" aria-live="polite" data-search-status=""/);
    expect(html).toMatch(/<p role="status" data-upload-status=""/);
    expect(html).not.toContain('role="alert"');
    expectNoFalseClaims(html);
  });

  it("names uploaded file types from the extension", () => {
    expect(fileType("handover.txt")).toBe("Text");
    expect(fileType("warranty.md")).toBe("Markdown");
    expect(fileType("Notes.MARKDOWN")).toBe("Markdown");
  });
});

describe("ask the SOPs: answers", () => {
  it("quotes a sample SOP passage with its title, section, source label and a link to the section", () => {
    const html = render(<PassageView passage={samplePassage} />);
    const t = text(html);
    expect(t).toContain("Sample SOP · KB-003");
    expect(t).toContain("Returns and replacement policy");
    expect(t).toContain("Section: Exceptions");
    expect(t).toContain("Returns outside the 7-day window need supervisor approval.");
    // Points are text, quoted as written: markup inside them is escaped, not rendered.
    expect(html).toContain("Damaged items &lt;b&gt;must&lt;/b&gt; be photographed &amp; logged.");
    expect(html).toMatch(/<a [^>]*href="\/knowledge\/KB-003#exceptions"[^>]*>Open KB-003 at “Exceptions”<\/a>/);
    expect(html).toContain("<blockquote");
  });

  it("labels an uploaded passage with its file name and links nowhere", () => {
    const html = render(<PassageView passage={uploadedPassage} />);
    const t = text(html);
    expect(t).toContain("Uploaded file · warranty.md");
    expect(t).toContain("Warranty claims");
    expect(t).toContain("Section: Claims");
    expect(t).toContain("Claims need the original invoice.");
    expect(t).not.toContain("Sample SOP");
    expect(html).not.toContain("<a ");
  });

  it("does not link a sample passage that has no link", () => {
    expect(render(<PassageView passage={{ ...samplePassage, link: null }} />)).not.toContain("<a ");
  });

  it("lists found passages best first and names what was searched", () => {
    const html = render(
      <SearchAnswer answer={{ outcome: "found", source: "knowledge-base+uploaded", question: "returns window", passages: [samplePassage, uploadedPassage] }} />,
    );
    const t = text(html);
    expect(t).toContain("You asked: “returns window”");
    expect(t).toContain("2 matching passages, best match first, quoted as written.");
    expect([...html.matchAll(/data-passage="([^"]+)"/g)].map((m) => m[1])).toEqual(["KB-003", "DOC-0001"]);
    expectNoFalseClaims(html);
  });

  it("says honestly when the documents do not cover the question, and shows no guess", () => {
    const html = render(<SearchAnswer answer={{ outcome: "not_found", source: "knowledge-base", question: "parking rules", searched_articles: 8 }} />);
    const t = text(html);
    expect(t).toContain("You asked: “parking rules”");
    expect(t).toContain("The company documents don't cover this, so there is no answer to show. Searched 8 documents.");
    expect(html).not.toContain("data-passage");
    expect(html).not.toContain("<blockquote");
    expect(text(render(<SearchAnswer answer={{ outcome: "not_found", source: "knowledge-base", question: "x", searched_articles: 1 }} />))).toContain(
      "Searched 1 document.",
    );
    expect(text(render(<SearchAnswer answer={{ outcome: "not_found", source: "knowledge-base", question: "x", searched_articles: 0 }} />))).toContain(
      "No documents uploaded yet. Upload a file to ask about it.",
    );
  });
});

describe("ask the SOPs: problems", () => {
  it("explains that the backend must be running on this computer when it cannot be reached", () => {
    const html = render(
      <ProblemNotice problem={{ title: "Could not load the uploaded files", failure: { ok: false, kind: "unreachable", status: null, reasons: [] } }} onCheckAgain={() => {}} />,
    );
    expect(html).toContain('role="alert"');
    const t = text(html);
    expect(t).toContain("Could not load the uploaded files");
    expect(t).toMatch(/Could not reach the backend at http:\/\/\S+\. This panel needs the backend running \(start it with \.\/scripts\/dev\.sh\) and only works from this computer\./);
    expect(t).toContain("The rest of this page works without it.");
    expect(html).toMatch(/<button type="button"[^>]*>.*Check again<\/button>/);
  });

  it("shows the backend's reasons, the 403 message, or a fallback", () => {
    expect(describeFailure({ ok: false, kind: "rejected", status: 422, reasons: ["The file is empty."] }, "http://localhost:8000")).toEqual(["The file is empty."]);
    expect(describeFailure({ ok: false, kind: "rejected", status: 500, reasons: [] })).toEqual(["The backend answered with status 500 and gave no reason."]);
    expect(describeFailure({ ok: false, kind: "forbidden", status: 403, reasons: ["The demo data is available on this computer only."] })[0]).toBe(
      "The demo data is available on this computer only.",
    );
    expect(describeFailure({ ok: false, kind: "malformed", status: 200, reasons: [] })).toEqual([
      "The backend sent a response this page could not read, so nothing is shown.",
    ]);
    const html = render(<ProblemNotice problem={{ title: "Could not upload big.md", reasons: ["a", "b"] }} />);
    expect(html).toMatch(/<ul[^>]*><li>a<\/li><li>b<\/li><\/ul>/);
    expect(html).not.toContain("Check again");
  });
});
