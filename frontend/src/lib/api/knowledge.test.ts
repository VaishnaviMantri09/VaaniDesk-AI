import { afterEach, describe, expect, it, vi } from "vitest";

import {
  checkUploadContent,
  checkUploadFile,
  deleteDocument,
  listDocuments,
  parseDocument,
  parseDocumentList,
  parseErrorReasons,
  parsePassage,
  parseSearchResult,
  searchDocuments,
  uploadDocument,
} from "@/lib/api/knowledge";
import { env } from "@/lib/env";

const document = {
  id: "DOC-0001",
  title: "Warranty claims",
  file_name: "warranty.md",
  section_headings: ["Overview", "Claims"],
  size_bytes: 812,
  uploaded_at: "2026-12-06T10:15:00+05:30",
};

const samplePassage = {
  article_id: "KB-003",
  article_title: "Returns and replacement policy",
  section_heading: "Exceptions",
  section_anchor: "exceptions",
  points: ["Returns outside the 7-day window need supervisor approval."],
  link: "/knowledge/KB-003#exceptions",
  source: "knowledge_base",
  file_name: null,
};

const uploadedPassage = {
  article_id: "DOC-0001",
  article_title: "Warranty claims",
  section_heading: "Claims",
  section_anchor: "claims",
  points: ["Claims need the original invoice.", "Replace within 3 days."],
  link: null,
  source: "uploaded",
  file_name: "warranty.md",
};

const found = { outcome: "found", source: "knowledge-base+uploaded", question: "returns window", passages: [samplePassage, uploadedPassage] };
const notFound = { outcome: "not_found", source: "knowledge-base", question: "parking rules", searched_articles: 8 };

describe("parseDocument", () => {
  it("accepts a document summary", () => {
    expect(parseDocument(document)).toEqual(document);
    expect(parseDocumentList([document, { ...document, id: "DOC-0002" }])).toHaveLength(2);
    expect(parseDocumentList([])).toEqual([]);
  });

  it("rejects malformed summaries and lists", () => {
    for (const bad of [
      null,
      "DOC-0001",
      [document],
      { ...document, id: "KB-003" },
      { ...document, id: undefined },
      { ...document, title: "" },
      { ...document, file_name: 7 },
      { ...document, section_headings: "Overview" },
      { ...document, section_headings: ["Overview", 3] },
      { ...document, size_bytes: -1 },
      { ...document, size_bytes: 1.5 },
      { ...document, size_bytes: "812" },
      { ...document, uploaded_at: "yesterday" },
    ]) {
      expect(parseDocument(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(parseDocumentList({ documents: [document] })).toBeNull();
    expect(parseDocumentList([document, { ...document, id: 1 }])).toBeNull();
  });
});

describe("parseSearchResult", () => {
  it("accepts a found answer with sample and uploaded passages", () => {
    expect(parseSearchResult(found)).toEqual(found);
  });

  it("accepts not_found and invalid_input", () => {
    expect(parseSearchResult(notFound)).toEqual(notFound);
    expect(parseSearchResult({ outcome: "invalid_input", errors: ["question: must contain at least one letter or digit"] })).toEqual({
      outcome: "invalid_input",
      errors: ["question: must contain at least one letter or digit"],
    });
  });

  it("rejects unknown outcomes and missing or mistyped fields", () => {
    for (const bad of [
      undefined,
      [],
      { outcome: "maybe" },
      { ...found, source: "vertex" },
      { ...found, question: 4 },
      { ...found, passages: [] },
      { ...found, passages: [samplePassage, samplePassage, samplePassage, samplePassage] },
      { ...found, passages: "KB-003" },
      { ...found, passages: [{ ...samplePassage, points: [] }] },
      { ...found, passages: [{ ...samplePassage, points: "Returns" }] },
      { ...found, passages: [{ ...samplePassage, source: "web" }] },
      { ...found, passages: [{ ...samplePassage, article_title: "" }] },
      { ...found, passages: [{ ...samplePassage, link: 3 }] },
      { ...found, passages: [{ ...uploadedPassage, file_name: null }] },
      { ...notFound, searched_articles: -1 },
      { ...notFound, searched_articles: "8" },
      { outcome: "invalid_input", errors: [] },
      { outcome: "invalid_input", errors: "too short" },
    ]) {
      expect(parseSearchResult(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("keeps only in-app SOP links, and never links an uploaded passage", () => {
    expect(parsePassage({ ...samplePassage, link: "javascript:alert(1)" })?.link).toBeNull();
    expect(parsePassage({ ...samplePassage, link: "https://example.com/KB-003" })?.link).toBeNull();
    expect(parsePassage({ ...samplePassage, link: "//evil.example/knowledge/KB-003" })?.link).toBeNull();
    expect(parsePassage({ ...samplePassage, link: null })?.link).toBeNull();
    expect(parsePassage({ ...samplePassage, link: "/knowledge/KB-003" })?.link).toBe("/knowledge/KB-003");
    expect(parsePassage({ ...uploadedPassage, link: "/knowledge/DOC-0001" })?.link).toBeNull();
  });
});

describe("parseErrorReasons", () => {
  it("reads the backend's reasons", () => {
    expect(parseErrorReasons({ detail: { reasons: ["The file is empty."] } })).toEqual(["The file is empty."]);
    expect(parseErrorReasons({ detail: "The demo data is available on this computer only." })).toEqual([
      "The demo data is available on this computer only.",
    ]);
  });

  it("reads FastAPI validation errors", () => {
    const body = {
      detail: [{ type: "string_too_short", loc: ["body", "content"], msg: "String should have at least 1 character", input: "" }],
    };
    expect(parseErrorReasons(body)).toEqual(["content: String should have at least 1 character"]);
  });

  it("returns no reasons for other shapes, so the caller falls back", () => {
    for (const body of [undefined, null, "oops", { detail: 5 }, { detail: { reasons: "x" } }, { detail: [{ loc: ["body"] }] }, { message: "x" }]) {
      expect(parseErrorReasons(body), JSON.stringify(body)).toEqual([]);
    }
  });
});

describe("upload checks", () => {
  it("accepts text and Markdown within the limit", () => {
    expect(checkUploadFile({ name: "warranty.md", size: 812 })).toEqual([]);
    expect(checkUploadFile({ name: "Returns.MARKDOWN", size: 100_000 })).toEqual([]);
    expect(checkUploadFile({ name: "notes.txt", size: 1 })).toEqual([]);
    expect(checkUploadContent("# Warranty\n- Keep the invoice.")).toEqual([]);
  });

  it("rejects PDF and Word files, empty files and files over 100,000 bytes", () => {
    expect(checkUploadFile({ name: "policy.pdf", size: 10 })[0]).toContain("PDF and Word files are not supported");
    expect(checkUploadFile({ name: "policy.docx", size: 10 })[0]).toContain("(.md, .markdown, .txt)");
    expect(checkUploadFile({ name: "empty.md", size: 0 })).toEqual(["The file is empty."]);
    expect(checkUploadFile({ name: "big.md", size: 100_001 })).toEqual(["The file is 100,001 bytes; the limit is 100,000 bytes."]);
    expect(checkUploadContent("  \n ")).toEqual(["The file is empty."]);
    expect(checkUploadContent("é".repeat(50_001))).toEqual(["The file is 100,002 bytes; the limit is 100,000 bytes."]);
  });
});

describe("requests", () => {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const stubFetch = (response: Response | Error) => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void input;
      void init;
      if (response instanceof Error) throw response;
      return response;
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };
  const call = (fetchMock: ReturnType<typeof stubFetch>) => {
    const [url, init] = fetchMock.mock.calls[0];
    const headers = new Headers(init?.headers);
    return { url, method: init?.method, body: init?.body, cache: init?.cache, accept: headers.get("Accept"), contentType: headers.get("Content-Type") };
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists documents with GET, no-store", async () => {
    const fetchMock = stubFetch(json(200, [document]));
    expect(await listDocuments()).toEqual({ ok: true, value: [document] });
    expect(call(fetchMock)).toEqual({
      url: `${env.apiBaseUrl}/api/v1/knowledge/documents`,
      method: "GET",
      body: undefined,
      cache: "no-store",
      accept: "application/json",
      contentType: null,
    });
  });

  it("uploads with a JSON POST and parses the 201 document", async () => {
    const fetchMock = stubFetch(json(201, document));
    expect(await uploadDocument({ fileName: "warranty.md", content: "# Warranty" })).toEqual({ ok: true, value: document });
    const sent = call(fetchMock);
    expect(sent.url).toBe(`${env.apiBaseUrl}/api/v1/knowledge/documents`);
    expect(sent.method).toBe("POST");
    expect(sent.contentType).toBe("application/json");
    expect(sent.cache).toBe("no-store");
    expect(JSON.parse(String(sent.body))).toEqual({ file_name: "warranty.md", content: "# Warranty" });
  });

  it("reports an upload rejected with reasons (422)", async () => {
    const reasons = ["warranty.md is already uploaded; delete it first to replace it."];
    stubFetch(json(422, { detail: { reasons } }));
    expect(await uploadDocument({ fileName: "warranty.md", content: "x" })).toEqual({ ok: false, kind: "rejected", status: 422, reasons });
  });

  it("reports a FastAPI validation error (422) and a store problem (503)", async () => {
    stubFetch(json(422, { detail: [{ loc: ["body", "content"], msg: "String should have at least 1 character" }] }));
    expect(await uploadDocument({ fileName: "a.md", content: "" })).toEqual({
      ok: false,
      kind: "rejected",
      status: 422,
      reasons: ["content: String should have at least 1 character"],
    });
    stubFetch(json(503, { detail: { reasons: ["The local demo store could not be read or saved.", "bad json"] } }));
    expect(await listDocuments()).toMatchObject({ ok: false, kind: "rejected", status: 503, reasons: ["The local demo store could not be read or saved.", "bad json"] });
  });

  it("deletes with DELETE and treats 204 (no body) as success", async () => {
    const fetchMock = stubFetch(new Response(null, { status: 204 }));
    expect(await deleteDocument("DOC-0001")).toEqual({ ok: true, value: null });
    const sent = call(fetchMock);
    expect(sent.url).toBe(`${env.apiBaseUrl}/api/v1/knowledge/documents/DOC-0001`);
    expect(sent.method).toBe("DELETE");
    expect(sent.body).toBeUndefined();
  });

  it("encodes the document ID and reports a 404", async () => {
    const fetchMock = stubFetch(json(404, { detail: { reasons: ["No document DOC-0009."] } }));
    expect(await deleteDocument("DOC-0009/../x")).toEqual({ ok: false, kind: "rejected", status: 404, reasons: ["No document DOC-0009."] });
    expect(call(fetchMock).url).toBe(`${env.apiBaseUrl}/api/v1/knowledge/documents/DOC-0009%2F..%2Fx`);
  });

  it("searches with a JSON POST and parses each outcome", async () => {
    const fetchMock = stubFetch(json(200, found));
    expect(await searchDocuments("returns window")).toEqual({ ok: true, value: found });
    const sent = call(fetchMock);
    expect(sent.url).toBe(`${env.apiBaseUrl}/api/v1/knowledge/search`);
    expect(sent.method).toBe("POST");
    expect(sent.contentType).toBe("application/json");
    expect(JSON.parse(String(sent.body))).toEqual({ question: "returns window" });

    stubFetch(json(200, notFound));
    expect(await searchDocuments("parking rules")).toEqual({ ok: true, value: notFound });
    stubFetch(json(200, { outcome: "invalid_input", errors: ["Ask a question."] }));
    expect(await searchDocuments("?")).toEqual({ ok: true, value: { outcome: "invalid_input", errors: ["Ask a question."] } });
  });

  it("reports a malformed 200 instead of trusting it", async () => {
    stubFetch(json(200, { outcome: "found", source: "knowledge-base", question: "x", passages: [{ article_id: "KB-003" }] }));
    expect(await searchDocuments("x")).toEqual({ ok: false, kind: "malformed", status: 200, reasons: [] });
    stubFetch(new Response("<html>", { status: 200 }));
    expect(await listDocuments()).toEqual({ ok: false, kind: "malformed", status: 200, reasons: [] });
  });

  it("reports 403 as forbidden with the backend's message", async () => {
    stubFetch(json(403, { detail: "The demo data is available on this computer only." }));
    expect(await listDocuments()).toEqual({ ok: false, kind: "forbidden", status: 403, reasons: ["The demo data is available on this computer only."] });
  });

  it("reports a network failure as unreachable, without retrying", async () => {
    const fetchMock = stubFetch(new TypeError("Failed to fetch"));
    expect(await searchDocuments("returns")).toEqual({ ok: false, kind: "unreachable", status: null, reasons: [] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("passes the abort signal through", async () => {
    const fetchMock = stubFetch(json(200, []));
    const controller = new AbortController();
    await listDocuments(controller.signal);
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(controller.signal);
  });
});
