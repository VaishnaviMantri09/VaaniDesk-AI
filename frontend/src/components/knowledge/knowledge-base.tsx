"use client";

import { type ChangeEvent, type FormEvent, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Search, Upload } from "lucide-react";

import { ProblemNotice, type Problem, SearchAnswer, type Answer } from "@/components/knowledge/ask-documents";
import { PageHeader } from "@/components/layout/page-header";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  checkUploadContent,
  checkUploadFile,
  deleteDocument,
  DOCUMENT_EXTENSIONS,
  type KnowledgeDocument,
  type KnowledgeFailure,
  listDocuments,
  MAX_QUESTION_LENGTH,
  searchDocuments,
  uploadDocument,
} from "@/lib/api/knowledge";
import type { ArticleId } from "@/lib/domain/common";
import { searchTerms } from "@/lib/domain/inventory";
import { knowledgeHref } from "@/lib/navigation";
import { cn } from "@/lib/utils";

/*
 * The knowledge base: one list of documents (files uploaded to the local backend, then the read-only
 * sample SOPs), an Upload button, and a question box that quotes matching passages from the uploaded
 * files (the backend's search covers uploads only). Every backend call
 * runs in a handler or effect, so the prerendered page never depends on the backend.
 */

/** A sample SOP row. `keywords` is what the list filter matches (ID, title, summary, category, tags). */
export type SopEntry = { id: ArticleId; title: string; keywords: string };

type DocumentsState =
  | { state: "loading" }
  | { state: "ready"; documents: KnowledgeDocument[] }
  | { state: "failed"; failure: KnowledgeFailure };

type Pending = { uploading: string } | { deleting: string } | "search";

const fieldClass =
  "h-11 w-full rounded-lg border border-input bg-card px-3.5 text-sm text-foreground shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40";

/** "Markdown" or "Text", from an uploaded file's extension. */
export function fileType(fileName: string): string {
  return fileName.toLowerCase().endsWith(".txt") ? "Text" : "Markdown";
}

const matches = (text: string, terms: readonly string[]) => {
  const haystack = text.toLowerCase();
  return terms.every((term) => haystack.includes(term));
};

export function KnowledgeBase({ title, description, sops }: { title: string; description: string; sops: readonly SopEntry[] }) {
  const id = useId();
  const [documents, setDocuments] = useState<DocumentsState>({ state: "loading" });
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState("");
  const [problem, setProblem] = useState<Problem | null>(null);
  const [query, setQuery] = useState("");
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [askProblem, setAskProblem] = useState<Problem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const lifetime = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  // One controller per mount: unmounting aborts any request still in flight.
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    listDocuments(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setDocuments(result.ok ? { state: "ready", documents: result.value } : { state: "failed", failure: result });
    });
    return () => controller.abort();
  }, [attempt]);

  const busy = pending !== null;
  const stillMounted = () => lifetime.current !== null && !lifetime.current.signal.aborted;

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = ""; // picking the same file again still fires change
    if (!file || busy) return;
    setNotice("");
    setProblem(null);
    const nameProblems = checkUploadFile(file);
    if (nameProblems.length > 0) {
      setProblem({ title: `Could not upload ${file.name}`, reasons: nameProblems });
      return;
    }
    setPending({ uploading: file.name });
    let content: string;
    try {
      content = await file.text();
    } catch {
      if (!stillMounted()) return;
      setPending(null);
      setProblem({ title: `Could not read ${file.name}`, reasons: ["Try choosing the file again."] });
      return;
    }
    const contentProblems = checkUploadContent(content);
    if (contentProblems.length > 0) {
      if (!stillMounted()) return;
      setPending(null);
      setProblem({ title: `Could not upload ${file.name}`, reasons: contentProblems });
      return;
    }
    const result = await uploadDocument({ fileName: file.name, content }, lifetime.current?.signal);
    if (!stillMounted()) return;
    setPending(null);
    if (!result.ok) {
      setProblem({ title: `Could not upload ${file.name}`, failure: result });
      return;
    }
    const added = result.value;
    setDocuments((current) =>
      current.state === "ready" ? { state: "ready", documents: [added, ...current.documents.filter((d) => d.id !== added.id)] } : current,
    );
    setNotice(`Uploaded ${added.file_name}.`);
  }

  async function remove(document: KnowledgeDocument) {
    if (busy) return;
    setPending({ deleting: document.id });
    setNotice("");
    setProblem(null);
    const result = await deleteDocument(document.id, lifetime.current?.signal);
    if (!stillMounted()) return;
    setPending(null);
    if (result.ok || (result.kind === "rejected" && result.status === 404)) {
      setDocuments((current) =>
        current.state === "ready" ? { state: "ready", documents: current.documents.filter((d) => d.id !== document.id) } : current,
      );
    }
    if (result.ok) setNotice(`Deleted ${document.file_name}.`);
    else setProblem({ title: `Could not delete ${document.file_name}`, failure: result });
  }

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const trimmed = question.trim();
    if (!trimmed) {
      setAnswer(null);
      setAskProblem({ title: "Type a question first", reasons: [] });
      return;
    }
    // Clear the previous answer so the live region announces the new one, even if it is the same.
    setPending("search");
    setAnswer(null);
    setAskProblem(null);
    const result = await searchDocuments(trimmed.slice(0, MAX_QUESTION_LENGTH), lifetime.current?.signal);
    if (!stillMounted()) return;
    setPending(null);
    if (!result.ok) setAskProblem({ title: "Could not search the documents", failure: result });
    else if (result.value.outcome === "invalid_input") setAskProblem({ title: "The question could not be searched", reasons: result.value.errors });
    else setAnswer(result.value);
  }

  const terms = searchTerms(query);
  const uploads = documents.state === "ready" ? documents.documents.filter((d) => matches(`${d.title} ${d.file_name}`, terms)) : [];
  const shownSops = sops.filter((s) => matches(s.keywords, terms));
  const uploading = pending !== null && typeof pending === "object" && "uploading" in pending ? pending.uploading : null;
  const deleting = pending !== null && typeof pending === "object" && "deleting" in pending ? pending.deleting : null;
  const empty = uploads.length === 0 && shownSops.length === 0 && !uploading;

  return (
    <>
      <PageHeader
        title={title}
        description={description}
        actions={
          <Button size="lg" className="h-10 px-4" disabled={busy} onClick={() => fileInput.current?.click()} data-upload-button="">
            <Upload aria-hidden="true" />
            {uploading ? "Uploading…" : "Upload"}
          </Button>
        }
      />
      <input
        ref={fileInput}
        type="file"
        accept={[...DOCUMENT_EXTENSIONS, "text/markdown", "text/plain"].join(",")}
        onChange={upload}
        aria-label="Upload a text or Markdown file"
        className="sr-only"
        tabIndex={-1}
      />

      <div className="flex flex-col gap-4">
        {problem && <ProblemNotice problem={problem} />}
        {documents.state === "failed" && (
          <ProblemNotice
            problem={{ title: "Could not load uploaded files", failure: documents.failure }}
            onCheckAgain={() => {
              setDocuments({ state: "loading" });
              setAttempt((n) => n + 1);
            }}
            busy={busy}
          />
        )}
        <p role="status" data-upload-status="" className="text-sm empty:hidden">
          {notice}
        </p>

        <div className="relative">
          <label htmlFor={`${id}-filter`} className="sr-only">
            Search documents
          </label>
          <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            id={`${id}-filter`}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search documents"
            autoComplete="off"
            className={cn(fieldClass, "pl-10")}
          />
        </div>

        <div className="overflow-hidden rounded-xl border bg-card shadow-xs">
          <table className="w-full text-sm" data-documents-table="">
            <caption className="sr-only">Knowledge documents with type and status</caption>
            <thead className="border-b bg-muted/40 text-left text-xs font-medium text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">
                  Name
                </th>
                <th scope="col" className="hidden px-4 py-3 font-medium sm:table-cell">
                  Type
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  Status
                </th>
                <th scope="col" className="px-4 py-3 text-right font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {uploading && (
                <tr data-document-row="uploading" className="align-middle">
                  <th scope="row" className="px-4 py-3.5 text-left font-medium">
                    {uploading}
                  </th>
                  <td className="hidden px-4 py-3.5 sm:table-cell">{fileType(uploading)}</td>
                  <td className="px-4 py-3.5">
                    <StatusBadge tone="info">Uploading…</StatusBadge>
                  </td>
                  <td />
                </tr>
              )}
              {uploads.map((d) => (
                <tr key={d.id} data-document-row={d.id} className="align-middle transition-colors hover:bg-muted/25">
                  <th scope="row" className="px-4 py-3.5 text-left font-normal">
                    <span className="block font-medium text-pretty break-words">{d.title}</span>
                    <span className="block text-xs break-all text-muted-foreground">{d.file_name}</span>
                  </th>
                  <td className="hidden px-4 py-3.5 sm:table-cell">{fileType(d.file_name)}</td>
                  <td className="px-4 py-3.5">
                    {deleting === d.id ? <StatusBadge tone="neutral">Deleting…</StatusBadge> : <StatusBadge tone="ok">Ready</StatusBadge>}
                  </td>
                  <td className="px-4 py-3.5 text-right">
                    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => remove(d)} aria-label={`Delete ${d.file_name}`}>
                      Delete
                    </Button>
                  </td>
                </tr>
              ))}
              {shownSops.map((s) => (
                <tr key={s.id} data-document-row={s.id} className="align-middle transition-colors hover:bg-muted/25">
                  <th scope="row" className="px-4 py-3.5 text-left font-medium text-pretty">
                    {s.title}
                  </th>
                  <td className="hidden px-4 py-3.5 sm:table-cell">SOP</td>
                  <td className="px-4 py-3.5">
                    {/* Read-only sample pages: the backend's search (and the assistant) covers uploads only. */}
                    <StatusBadge tone="neutral">Sample</StatusBadge>
                  </td>
                  <td className="px-4 py-3.5 text-right">
                    <Link href={knowledgeHref(s.id)} aria-label={`View ${s.title}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                      View
                    </Link>
                  </td>
                </tr>
              ))}
              {empty && (
                <tr>
                  <td colSpan={4} className="px-4 py-10 text-center text-sm text-muted-foreground">
                    No documents match “{query.trim()}”.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {documents.state === "loading" && <p className="text-xs text-muted-foreground">Loading uploaded files…</p>}
      </div>

      <section aria-labelledby={`${id}-ask`} data-ask-documents="" className="flex flex-col gap-3">
        <h2 id={`${id}-ask`} className="font-heading text-base font-semibold tracking-tight">
          Ask a question
        </h2>
        <form onSubmit={ask} className="flex flex-col gap-2 sm:flex-row">
          <label htmlFor={`${id}-question`} className="sr-only">
            Question
          </label>
          <input
            id={`${id}-question`}
            type="text"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            maxLength={MAX_QUESTION_LENGTH}
            placeholder="Ask about your uploaded documents"
            autoComplete="off"
            className={cn(fieldClass, "min-w-0 flex-1")}
          />
          <Button type="submit" size="lg" variant="outline" disabled={busy} className="h-11 px-4">
            {pending === "search" ? "Searching…" : "Ask"}
          </Button>
        </form>
        {askProblem && <ProblemNotice problem={askProblem} />}
        <div role="status" aria-live="polite" data-search-status="">
          {answer && <SearchAnswer answer={answer} />}
        </div>
      </section>
    </>
  );
}
