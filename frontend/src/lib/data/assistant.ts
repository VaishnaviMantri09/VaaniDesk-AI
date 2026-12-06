import "server-only";

import { copy, findCopy } from "@/lib/data/sample";
import type { AssistantSession } from "@/lib/domain/assistant";
import type { SessionId } from "@/lib/domain/common";
import { assistantSessions } from "@/lib/mock/assistant-sessions";

/** Recorded sample conversations. Every action in them is simulated. */
export async function listSessions(): Promise<AssistantSession[]> {
  return copy(assistantSessions);
}

export async function getSession(id: SessionId): Promise<AssistantSession | null> {
  return findCopy(assistantSessions, id);
}
