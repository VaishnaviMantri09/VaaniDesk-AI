import { accessReady, withPasscode } from "@/lib/api/access";
import { env } from "@/lib/env";

/*
 * The local SOP document routes (backend/app/api/routes/knowledge.py): list, upload and delete
 * uploaded files, and the keyword search that quotes matching SOP passages. The backend answers
 * these only from this computer, so every call can fail with "unreachable" or "forbidden".
 *
 * Responses are treated as untrusted: each parser checks the fields the UI uses and returns null
 * for anything malformed. Request functions never throw (an aborted request also comes back as
 * "unreachable"; callers check their own AbortSignal before using a result).
 */

/** Mirrors backend MAX_DOCUMENT_BYTES: the largest file the backend accepts. */
export const MAX_DOCUMENT_BYTES = 100_000;
/** Mirrors backend MAX_QUESTION_LENGTH. */
export const MAX_QUESTION_LENGTH = 300;
/** Mirrors backend DOCUMENT_EXTENSIONS. */
export const DOCUMENT_EXTENSIONS = [".md", ".markdown", ".txt"] as const;

const DOCUMENTS_PATH = "/api/v1/knowledge/documents";
const SEARCH_PATH = "/api/v1/knowledge/search";

/** Mirrors backend/app/api/routes/demo.py::DocumentSummary. */
export type KnowledgeDocument = {
  id: string;
  title: string;
  file_name: string;
  section_headings: string[];
  size_bytes: number;
  uploaded_at: string;
};

export type PassageSource = "knowledge_base" | "uploaded";
export type SearchScope = "knowledge-base" | "knowledge-base+uploaded";

/** Mirrors backend/app/schemas/knowledge.py::DocumentPassage. `points` are quoted verbatim. */
export type DocumentPassage = {
  article_id: string;
  article_title: string;
  section_heading: string;
  section_anchor: string;
  points: string[];
  /** An in-app path such as /knowledge/KB-003#exceptions, or null (always null for uploads). */
  link: string | null;
  source: PassageSource;
  file_name: string | null;
};

export type DocumentSearchFound = {
  outcome: "found";
  source: SearchScope;
  question: string;
  passages: DocumentPassage[];
};

export type DocumentSearchNotFound = {
  outcome: "not_found";
  source: SearchScope;
  question: string;
  searched_articles: number;
};

export type DocumentSearchInvalidInput = { outcome: "invalid_input"; errors: string[] };

export type DocumentSearchResult = DocumentSearchFound | DocumentSearchNotFound | DocumentSearchInvalidInput;

/**
 * Why a request did not produce a usable result:
 * - unreachable: no response at all (backend not running, wrong URL, CORS, or aborted);
 * - forbidden: HTTP 403, the backend only answers this computer and allowed origins;
 * - rejected: any other non-2xx status, with the backend's reasons when it gave any;
 * - malformed: a 2xx response whose body is not what the contract promises.
 */
export type KnowledgeFailure = {
  ok: false;
  kind: "unreachable" | "forbidden" | "rejected" | "malformed";
  status: number | null;
  reasons: string[];
};

export type KnowledgeResult<T> = { ok: true; value: T } | KnowledgeFailure;

// ---------------------------------------------------------------------------------------------
// Parsers

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
const isScope = (value: unknown): value is SearchScope => value === "knowledge-base" || value === "knowledge-base+uploaded";

const DOCUMENT_ID = /^DOC-\d+$/;
/** The only links rendered: an SOP page in this app, optionally with a section anchor. */
const SAFE_SOP_LINK = /^\/knowledge\/[A-Za-z0-9-]+(#[A-Za-z0-9_-]+)?$/;

/** One uploaded document summary, or null if any field is missing or of the wrong type. */
export function parseDocument(value: unknown): KnowledgeDocument | null {
  if (!isObject(value)) return null;
  const { id, title, file_name, section_headings, size_bytes, uploaded_at } = value;
  if (typeof id !== "string" || !DOCUMENT_ID.test(id)) return null;
  if (!isText(title) || !isText(file_name) || !isTextList(section_headings) || !isCount(size_bytes)) return null;
  if (typeof uploaded_at !== "string" || Number.isNaN(Date.parse(uploaded_at))) return null;
  return { id, title, file_name, section_headings: [...section_headings], size_bytes, uploaded_at };
}

/** The document list, or null if it is not an array or any entry is malformed. */
export function parseDocumentList(value: unknown): KnowledgeDocument[] | null {
  if (!Array.isArray(value)) return null;
  const documents: KnowledgeDocument[] = [];
  for (const entry of value) {
    const document = parseDocument(entry);
    if (!document) return null;
    documents.push(document);
  }
  return documents;
}

/**
 * One quoted passage, or null if malformed. An uploaded passage must name its file and never links
 * anywhere; a sample SOP link is kept only if it is an in-app SOP path (anything else becomes null).
 */
export function parsePassage(value: unknown): DocumentPassage | null {
  if (!isObject(value)) return null;
  const { article_id, article_title, section_heading, section_anchor, points, link, source, file_name } = value;
  if (!isText(article_id) || !isText(article_title) || !isText(section_heading)) return null;
  if (typeof section_anchor !== "string") return null;
  if (!isTextList(points) || points.length === 0) return null;
  if (link !== null && typeof link !== "string") return null;
  if (file_name !== null && typeof file_name !== "string") return null;
  if (source === "uploaded") {
    if (!isText(file_name)) return null;
    return { article_id, article_title, section_heading, section_anchor, points: [...points], link: null, source, file_name };
  }
  if (source !== "knowledge_base") return null;
  return {
    article_id,
    article_title,
    section_heading,
    section_anchor,
    points: [...points],
    link: typeof link === "string" && SAFE_SOP_LINK.test(link) ? link : null,
    source,
    file_name: null,
  };
}

/** A search answer, or null if it matches none of the three outcomes exactly. */
export function parseSearchResult(value: unknown): DocumentSearchResult | null {
  if (!isObject(value)) return null;
  switch (value.outcome) {
    case "found": {
      const { source, question, passages } = value;
      if (!isScope(source) || typeof question !== "string" || !Array.isArray(passages)) return null;
      if (passages.length < 1 || passages.length > 3) return null;
      const parsed: DocumentPassage[] = [];
      for (const entry of passages) {
        const passage = parsePassage(entry);
        if (!passage) return null;
        parsed.push(passage);
      }
      return { outcome: "found", source, question, passages: parsed };
    }
    case "not_found": {
      const { source, question, searched_articles } = value;
      if (!isScope(source) || typeof question !== "string" || !isCount(searched_articles)) return null;
      return { outcome: "not_found", source, question, searched_articles };
    }
    case "invalid_input": {
      const { errors } = value;
      if (!isTextList(errors) || errors.length === 0) return null;
      return { outcome: "invalid_input", errors: [...errors] };
    }
    default:
      return null;
  }
}

/**
 * The reasons in an error body. Handles the backend's `{"detail": {"reasons": [...]}}`, a plain
 * `{"detail": "..."}` (the 403), and FastAPI's own validation errors (`detail` is a list of
 * `{loc, msg}`). Returns [] when none of these shapes is present, so callers can fall back.
 */
export function parseErrorReasons(body: unknown): string[] {
  if (!isObject(body)) return [];
  const { detail } = body;
  if (isText(detail)) return [detail];
  if (isObject(detail)) return Array.isArray(detail.reasons) ? detail.reasons.filter(isText) : [];
  if (!Array.isArray(detail)) return [];
  const reasons: string[] = [];
  for (const item of detail) {
    if (!isObject(item) || !isText(item.msg)) continue;
    const field = Array.isArray(item.loc) ? item.loc.filter((part) => part !== "body" && typeof part === "string").at(-1) : undefined;
    reasons.push(typeof field === "string" ? `${field}: ${item.msg}` : item.msg);
  }
  return reasons;
}

// ---------------------------------------------------------------------------------------------
// Client-side checks (the backend checks the same rules again)

const byteCount = new Intl.NumberFormat("en-US");

/** Reasons a picked file cannot be uploaded, from its name and size alone. [] when it may be sent. */
export function checkUploadFile(file: { name: string; size: number }): string[] {
  const name = file.name.toLowerCase();
  if (!DOCUMENT_EXTENSIONS.some((extension) => name.endsWith(extension))) {
    return ["Only text and Markdown files can be uploaded (.md, .markdown, .txt). PDF and Word files are not supported in this demo."];
  }
  if (file.size === 0) return ["The file is empty."];
  if (file.size > MAX_DOCUMENT_BYTES) {
    return [`The file is ${byteCount.format(file.size)} bytes; the limit is ${byteCount.format(MAX_DOCUMENT_BYTES)} bytes.`];
  }
  return [];
}

/** Reasons the text read from a file cannot be uploaded. [] when it may be sent. */
export function checkUploadContent(content: string): string[] {
  if (!content.trim()) return ["The file is empty."];
  const size = new TextEncoder().encode(content).length;
  if (size > MAX_DOCUMENT_BYTES) {
    return [`The file is ${byteCount.format(size)} bytes; the limit is ${byteCount.format(MAX_DOCUMENT_BYTES)} bytes.`];
  }
  return [];
}

// ---------------------------------------------------------------------------------------------
// Requests

type Sent = { ok: true; response: Response } | KnowledgeFailure;

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/** Like apiFetch, but keeps the error body's reasons and reports failures instead of throwing. */
async function send(path: string, method: "GET" | "POST" | "DELETE", body?: unknown, signal?: AbortSignal): Promise<Sent> {
  await accessReady();
  const headers = withPasscode(new Headers({ Accept: "application/json" }));
  if (body !== undefined) headers.set("Content-Type", "application/json");

  let response: Response;
  try {
    response = await fetch(`${env.apiBaseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
      cache: "no-store",
    });
  } catch {
    return { ok: false, kind: "unreachable", status: null, reasons: [] };
  }
  if (response.ok) return { ok: true, response };
  return {
    ok: false,
    kind: response.status === 403 ? "forbidden" : "rejected",
    status: response.status,
    reasons: parseErrorReasons(await readJson(response)),
  };
}

async function receive<T>(sent: Sent, parse: (body: unknown) => T | null): Promise<KnowledgeResult<T>> {
  if (!sent.ok) return sent;
  const value = parse(await readJson(sent.response));
  if (value === null) return { ok: false, kind: "malformed", status: sent.response.status, reasons: [] };
  return { ok: true, value };
}

/** GET the uploaded documents, newest first. */
export async function listDocuments(signal?: AbortSignal): Promise<KnowledgeResult<KnowledgeDocument[]>> {
  return receive(await send(DOCUMENTS_PATH, "GET", undefined, signal), parseDocumentList);
}

/** POST one text or Markdown file's content. */
export async function uploadDocument(
  upload: { fileName: string; content: string },
  signal?: AbortSignal,
): Promise<KnowledgeResult<KnowledgeDocument>> {
  const sent = await send(DOCUMENTS_PATH, "POST", { file_name: upload.fileName, content: upload.content }, signal);
  return receive(sent, parseDocument);
}

/** DELETE an uploaded document. Success is 204 with no body. */
export async function deleteDocument(id: string, signal?: AbortSignal): Promise<KnowledgeResult<null>> {
  const sent = await send(`${DOCUMENTS_PATH}/${encodeURIComponent(id)}`, "DELETE", undefined, signal);
  return sent.ok ? { ok: true, value: null } : sent;
}

/** POST a question; the answer is quoted passages, not_found, or invalid_input. */
export async function searchDocuments(question: string, signal?: AbortSignal): Promise<KnowledgeResult<DocumentSearchResult>> {
  return receive(await send(SEARCH_PATH, "POST", { question }, signal), parseSearchResult);
}
