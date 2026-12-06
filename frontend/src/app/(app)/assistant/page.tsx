import type { Metadata } from "next";

import { PageHeader } from "@/components/layout/page-header";
import { PageContainer } from "@/components/shared/page-container";
import { type SampleConversationItem, SampleConversationList } from "@/components/voice/sample-conversations";
import { listSessions } from "@/lib/data/assistant";
import { getWorkspace } from "@/lib/data/workspace";
import type { AssistantSession } from "@/lib/domain/assistant";
import { toEpochMs } from "@/lib/domain/time";
import { appRoutes } from "@/lib/navigation";
import { getSampleAudio } from "@/lib/voice/sample-audio";

const route = appRoutes.assistant;

export const metadata: Metadata = { title: route.title, description: route.description };

/** The caller's opening question, in English: the conversation's one-line description. */
function describe(session: AssistantSession): string {
  const opening = session.messages.find((m) => m.role === "user") ?? session.messages[0];
  return opening ? (opening.translation ?? opening.text) : "";
}

/** Server component: the sample conversations, by workspace language, then most recent first. */
export default async function SampleConversationsPage() {
  const [sessions, workspace] = await Promise.all([listSessions(), getWorkspace()]);
  const order = (s: AssistantSession) => {
    const index = workspace.languages.indexOf(s.language);
    return index === -1 ? workspace.languages.length : index;
  };
  const items: SampleConversationItem[] = [...sessions]
    .sort((a, b) => order(a) - order(b) || toEpochMs(b.startedAt) - toEpochMs(a.startedAt))
    .map((s) => ({ id: s.id, title: s.title, language: s.language, description: describe(s), audio: getSampleAudio(s.id) }));

  return (
    <PageContainer className="max-w-4xl">
      <PageHeader title={route.title} description={route.description} />
      {items.length > 0 ? (
        <SampleConversationList items={items} />
      ) : (
        <p className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">No sample conversations yet.</p>
      )}
    </PageContainer>
  );
}
