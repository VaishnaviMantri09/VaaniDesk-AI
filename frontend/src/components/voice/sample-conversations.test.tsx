import { existsSync, statSync } from "node:fs";
import path from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ConversationDetail, SampleConversationList } from "@/components/voice/sample-conversations";
import { listSessions } from "@/lib/data/assistant";
import { listTeamMembers } from "@/lib/data/workspace";
import { toReplaySession } from "@/lib/voice/replay-view";
import { activeSegment, formatClock, getSampleAudio } from "@/lib/voice/sample-audio";

const [sessions, members] = await Promise.all([listSessions(), listTeamMembers()]);
const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/'/g, "&#x27;").replace(/"/g, "&quot;");
const noLookups = { members, products: [], dispatches: [], tickets: [], articles: [], escalations: [] };

describe("sample conversation audio", () => {
  it("has an audio file for every sample conversation, with one segment per line, in order", () => {
    for (const session of sessions) {
      const audio = getSampleAudio(session.id);
      expect(audio, session.id).not.toBeNull();
      const file = path.join(process.cwd(), "public", audio!.src);
      expect(existsSync(file), file).toBe(true);
      expect(statSync(file).size, file).toBeGreaterThan(10_000);
      expect(audio!.segments.map((s) => s.messageId)).toEqual(session.messages.map((m) => m.id));
      let previous = 0;
      for (const s of audio!.segments) {
        expect(s.start).toBeGreaterThanOrEqual(previous);
        expect(s.end).toBeGreaterThan(s.start);
        previous = s.end;
      }
      expect(audio!.duration).toBeGreaterThanOrEqual(previous);
    }
  });

  it("formats clock times and finds the line being spoken", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(75.4)).toBe("1:15");
    expect(formatClock(Number.NaN)).toBe("0:00");
    const segments = [
      { messageId: "a", start: 0.3, end: 2 },
      { messageId: "b", start: 2.6, end: 5 },
    ];
    expect(activeSegment(segments, 0.1)).toBeNull();
    expect(activeSegment(segments, 1)).toBe("a");
    expect(activeSegment(segments, 2.3)).toBeNull();
    expect(activeSegment(segments, 4.9)).toBe("b");
  });
});

describe("sample conversations page", () => {
  const items = sessions.map((s) => ({ id: s.id, title: s.title, language: s.language, description: "Opening question", audio: getSampleAudio(s.id) }));
  const html = renderToStaticMarkup(<SampleConversationList items={items} />);

  it("lists each conversation with a Play button, its audio, a link to its page, language and duration", () => {
    for (const s of sessions) {
      expect(html).toContain(`aria-label="Play ${escape(s.title)}"`);
      expect(html).toContain(`src="/audio/samples/${s.id}.m4a"`);
      expect(html).toContain(`href="/assistant/${s.id}"`);
    }
    expect(html).toContain("Marathi");
    expect(html).toContain(formatClock(getSampleAudio("SES-0104")!.duration));
    expect(html).not.toContain('role="alert"');
  });
});

describe("sample conversation page", () => {
  it("shows the player and every line, in the original script with the English translation", () => {
    const session = sessions.find((s) => s.id === "SES-0103")!;
    const html = renderToStaticMarkup(<ConversationDetail session={toReplaySession(session, noLookups)} audio={getSampleAudio(session.id)} />);
    expect(html).toContain('src="/audio/samples/SES-0103.m4a"');
    expect(html).toMatch(/<input type="range"[^>]*aria-label="Playback position, Fan regulator complaint from Nagpur"/);
    expect(html).toContain(`0:00 / ${formatClock(getSampleAudio("SES-0103")!.duration)}`);
    for (const message of session.messages) {
      expect(html).toContain(`data-message-id="${message.id}"`);
      expect(html).toContain(escape(message.text));
      if (message.translation) expect(html).toContain(escape(message.translation));
    }
    expect(html).toContain('lang="mr-IN"');
  });

  it("says so when a conversation has no audio", () => {
    const html = renderToStaticMarkup(<ConversationDetail session={toReplaySession(sessions[0], noLookups)} audio={null} />);
    expect(html).toContain("No audio is available for this conversation.");
    expect(html).not.toContain("<audio");
  });
});
