import { Suspense } from "react";
import type { Metadata } from "next";

import { PageHeader } from "@/components/layout/page-header";
import { PageContainer } from "@/components/shared/page-container";
import { LiveAssistant } from "@/components/voice/live/live-assistant";
import { env } from "@/lib/env";
import { appRoutes } from "@/lib/navigation";
import { liveSocketUrl } from "@/lib/voice/live/protocol";

const route = appRoutes.liveAssistant;

export const metadata: Metadata = { title: route.title, description: route.description };

async function LiveAssistantFromQuery({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const params = await searchParams;
  const raw = Array.isArray(params.q) ? params.q[0] : params.q;
  const initialPrompt = typeof raw === "string" ? raw.trim().slice(0, 500) : undefined;
  return <LiveAssistant socketUrl={liveSocketUrl(env.apiBaseUrl)} initialPrompt={initialPrompt} />;
}

/**
 * The voice assistant page. Supports optional `?q=` query parameter from Home so
 * typed requests or example commands arrive ready to send, wrapped in Suspense for Next.js 16 PPR.
 */
export default function LiveAssistantPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  return (
    <PageContainer>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
        <PageHeader title={route.title} description={route.description} />
        <Suspense fallback={<div className="min-h-[30rem] rounded-xl border bg-card shadow-xs" />}>
          <LiveAssistantFromQuery searchParams={searchParams} />
        </Suspense>
      </div>
    </PageContainer>
  );
}
