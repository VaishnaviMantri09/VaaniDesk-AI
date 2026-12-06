import Link from "next/link";

import { LANGUAGE_LABELS } from "@/lib/domain/common";
import type { ArticleCitation, KnowledgeArticle } from "@/lib/domain/knowledge";
import { sampleConversationHref } from "@/lib/navigation";

/*
 * An SOP's page. Server-rendered: the knowledge base is read only. Section headings carry the
 * section anchors, so /knowledge/KB-003#exceptions opens at that section.
 */

/** The procedure: each section's points under a numbered, linkable heading. */
export function ArticleBody({ article, anchors }: { article: KnowledgeArticle; anchors: readonly string[] }) {
  return (
    <div data-article-sections="" className="min-w-0 divide-y rounded-xl border bg-card p-4 shadow-xs sm:p-6">
      {article.sections.map((section, index) => (
        <section
          key={anchors[index]}
          aria-labelledby={anchors[index]}
          data-article-section={anchors[index]}
          className="scroll-mt-20 py-4 first:pt-0 last:pb-0"
        >
          <h2 id={anchors[index]} className="font-heading text-base font-semibold tracking-tight">
            <span className="text-muted-foreground tabular-nums">{index + 1}.</span> {section.heading}
          </h2>
          <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-pretty marker:text-muted-foreground">
            {section.points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** The sample conversations in which the assistant cites this SOP, each linking to its page. */
export function ArticleUsedIn({ citations }: { citations: readonly ArticleCitation[] }) {
  const sessions = [...new Map(citations.map((c) => [c.sessionId, c])).values()];
  if (sessions.length === 0) return null;
  return (
    <section aria-labelledby="article-used-in-heading" data-article-citations={sessions.length} className="flex flex-col gap-2">
      <h2 id="article-used-in-heading" className="text-sm font-medium text-muted-foreground">
        Used in sample conversations
      </h2>
      <ul className="flex flex-wrap gap-2">
        {sessions.map((c) => (
          <li key={c.sessionId}>
            <Link
              href={sampleConversationHref(c.sessionId)}
              data-citation-link={c.sessionId}
              className="inline-flex items-center gap-1.5 rounded-lg border bg-card px-3 py-1.5 text-sm font-medium shadow-xs hover:text-primary"
            >
              {c.sessionTitle}
              <span className="text-xs font-normal text-muted-foreground">{LANGUAGE_LABELS[c.language]}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
