import Link from "next/link";
import { RefreshCw, ServerOff } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { isLocalBackend } from "@/lib/api/access";
import type { DocumentPassage, DocumentSearchFound, DocumentSearchNotFound, KnowledgeFailure } from "@/lib/api/knowledge";
import { env } from "@/lib/env";

/*
 * Shared pieces of the knowledge base's document search (see knowledge-base.tsx): the answer to a
 * question, quoted as written with its citations, and the notice for a problem or failed request.
 * They take props only, so tests can render them.
 */

export type Answer = DocumentSearchFound | DocumentSearchNotFound;

/** A problem to show in a role="alert" box: a title and the reasons, or a failed request. */
export type Problem = { title: string; reasons: string[] } | { title: string; failure: KnowledgeFailure };

const sourceLabel = (passage: DocumentPassage) =>
  passage.source === "uploaded" ? `Uploaded file · ${passage.file_name}` : `Sample SOP · ${passage.article_id}`;

const documentCount = (n: number) => `${n} ${n === 1 ? "document" : "documents"}`;

/** The answer to a question: quoted passages with their citations, or the honest "not covered". */
export function SearchAnswer({ answer }: { answer: Answer }) {
  if (answer.outcome === "not_found") {
    return (
      <div data-search-answer="not_found" className="rounded-lg border border-dashed px-3 py-4 text-sm text-pretty">
        <p className="text-xs text-muted-foreground">You asked: “{answer.question}”</p>
        <p className="mt-1 font-medium">
          {answer.searched_articles === 0
            ? "No documents uploaded yet. Upload a file to ask about it."
            : `The company documents don't cover this, so there is no answer to show. Searched ${documentCount(answer.searched_articles)}.`}
        </p>
      </div>
    );
  }
  const n = answer.passages.length;
  return (
    <div data-search-answer="found" className="flex flex-col gap-3">
      <p className="text-sm text-pretty">
        <span className="block text-xs text-muted-foreground">You asked: “{answer.question}”</span>
        {n === 1 ? "1 matching passage" : `${n} matching passages`}, best match first, quoted as written.
      </p>
      <ol className="flex flex-col gap-3">
        {answer.passages.map((passage, index) => (
          <li key={`${passage.article_id}#${passage.section_anchor}#${index}`}>
            <PassageView passage={passage} />
          </li>
        ))}
      </ol>
    </div>
  );
}

/** One passage: its source label, document title and section, then its points verbatim. */
export function PassageView({ passage }: { passage: DocumentPassage }) {
  return (
    <figure data-passage={passage.article_id} data-passage-source={passage.source} className="rounded-lg border px-3 py-3 text-sm">
      <figcaption className="flex flex-col gap-0.5">
        <Badge variant="outline" data-source-label="" className="max-w-full truncate">
          {sourceLabel(passage)}
        </Badge>
        <cite data-passage-title="" className="mt-1 font-medium text-pretty not-italic">
          {passage.article_title}
        </cite>
        <span data-passage-section="" className="text-xs text-muted-foreground">
          Section: {passage.section_heading}
        </span>
      </figcaption>
      <blockquote className="mt-2 border-l-2 border-primary/30 pl-3">
        <ul className="list-disc space-y-1 pl-4 leading-relaxed text-pretty marker:text-muted-foreground">
          {passage.points.map((point, index) => (
            <li key={index}>{point}</li>
          ))}
        </ul>
      </blockquote>
      {passage.source === "knowledge_base" && passage.link && (
        <p className="mt-2 text-xs">
          <Link href={passage.link} data-passage-link="" className="rounded-sm font-medium text-primary hover:underline hover:underline-offset-4">
            Open {passage.article_id} at “{passage.section_heading}”
          </Link>
        </p>
      )}
    </figure>
  );
}

/** The plain-words explanation of a failed request. */
export function describeFailure(failure: KnowledgeFailure, apiBaseUrl: string = env.apiBaseUrl): string[] {
  switch (failure.kind) {
    case "unreachable":
      return [
        isLocalBackend(apiBaseUrl)
          ? `Could not reach the backend at ${apiBaseUrl}. This panel needs the backend running (start it with ./scripts/dev.sh) and only works from this computer.`
          : "Could not reach the VaaniDesk backend. Try again in a moment.",
        "The rest of this page works without it.",
      ];
    case "forbidden":
      if (!isLocalBackend(apiBaseUrl)) return failure.reasons.length > 0 ? failure.reasons : ["This site may not use the VaaniDesk demo."];
      return [
        ...(failure.reasons.length > 0 ? failure.reasons : ["The demo data is available on this computer only."]),
        "Open this page on the computer running the backend, at an allowed address (by default http://localhost:3000).",
      ];
    case "rejected":
      return failure.reasons.length > 0 ? failure.reasons : [`The backend answered with status ${failure.status ?? "unknown"} and gave no reason.`];
    case "malformed":
      return ["The backend sent a response this page could not read, so nothing is shown."];
  }
}

/** A role="alert" box: a title and the reasons, plus "Check again" for a failed document list. */
export function ProblemNotice({ problem, onCheckAgain, busy = false }: { problem: Problem; onCheckAgain?: () => void; busy?: boolean }) {
  const lines = "failure" in problem ? describeFailure(problem.failure) : problem.reasons;
  const offline = "failure" in problem && problem.failure.kind === "unreachable";
  return (
    <div role="alert" data-problem="" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-pretty">
      <p className="flex items-center gap-1.5 font-medium text-destructive">
        {offline && <ServerOff aria-hidden="true" className="size-4 shrink-0" />}
        {problem.title}
      </p>
      <Lines lines={lines} />
      {onCheckAgain && (
        <Button type="button" variant="outline" size="sm" onClick={onCheckAgain} disabled={busy} className="mt-2">
          <RefreshCw aria-hidden="true" />
          Check again
        </Button>
      )}
    </div>
  );
}

function Lines({ lines }: { lines: readonly string[] }) {
  if (lines.length === 0) return null;
  if (lines.length === 1) return <p className="mt-0.5">{lines[0]}</p>;
  return (
    <ul className="mt-0.5 list-disc space-y-0.5 pl-5">
      {lines.map((line, index) => (
        <li key={index}>{line}</li>
      ))}
    </ul>
  );
}
