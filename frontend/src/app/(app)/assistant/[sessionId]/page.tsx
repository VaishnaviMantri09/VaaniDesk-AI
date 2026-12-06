import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { PageContainer } from "@/components/shared/page-container";
import { ConversationDetail } from "@/components/voice/sample-conversations";
import { getSession, listSessions } from "@/lib/data/assistant";
import { listTeamMembers } from "@/lib/data/workspace";
import type { SessionId } from "@/lib/domain/common";
import { LANGUAGE_LABELS } from "@/lib/domain/common";
import { appRoutes } from "@/lib/navigation";
import { toReplaySession } from "@/lib/voice/replay-view";
import { getSampleAudio } from "@/lib/voice/sample-audio";

const isSessionId = (value: string): value is SessionId => /^SES-\d+$/.test(value);

/** Every sample conversation is prerendered. Other IDs render on request and get the 404 page. */
export async function generateStaticParams() {
  const sessions = await listSessions();
  return sessions.map((s) => ({ sessionId: s.id }));
}

export async function generateMetadata({ params }: PageProps<"/assistant/[sessionId]">): Promise<Metadata> {
  const { sessionId } = await params;
  const session = isSessionId(sessionId) ? await getSession(sessionId) : null;
  return { title: session ? session.title : "Conversation not found" };
}

async function ConversationContent({ params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  const [session, members] = await Promise.all([isSessionId(sessionId) ? getSession(sessionId) : null, listTeamMembers()]);
  if (!session) notFound();
  // Only the speaker and the messages are shown, so the record lookups for action labels are not needed.
  const replay = toReplaySession(session, { members, products: [], dispatches: [], tickets: [], articles: [], escalations: [] });

  return (
    <>
      <PageHeader title={replay.title} description={`${LANGUAGE_LABELS[replay.language]} · ${replay.speaker.name}, ${replay.speaker.role}`} />
      <ConversationDetail session={replay} audio={getSampleAudio(replay.id)} />
    </>
  );
}

/** Server component: one sample conversation, with its audio and transcript. */
export default function SampleConversationPage({ params }: PageProps<"/assistant/[sessionId]">) {
  return (
    <PageContainer className="max-w-4xl">
      <Link
        href={appRoutes.assistant.href}
        className="inline-flex w-fit items-center gap-1.5 rounded-sm text-sm font-medium text-primary hover:underline hover:underline-offset-4"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        Sample conversations
      </Link>
      <Suspense fallback={<div aria-hidden="true" className="h-64 rounded-xl border bg-card shadow-xs" />}>
        <ConversationContent params={params} />
      </Suspense>
    </PageContainer>
  );
}
