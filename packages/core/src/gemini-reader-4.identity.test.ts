import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  chatLoaded, chatPathOk, deepResearchPending, deepResearchSeen, firstUserMessage, latestAnswer, mixedConversations,
  notReadyYet, pageHash, scheduleConfirmation, userMessages,
} from "./gemini-reader.js";

test("gemini reader part 4: Rust identity fixture", () => {
  const page = (text: string, elements: string[] = [], url = "https://gemini.google.com/app/abc123") => ({ url, title: "", text, elements });
  const side = [`1: link "Sidebar Title" → /app/other01`];
  const texts = [
    "",
    "Sidebar Title\nYou said\nKesherAI#4 whales\nGemini said\nStart research\nplan",
    "אמרת\nשאלה ארוכה על לוויתנים\nGemini אמר\nהצגת תהליך החשיבה\nתשובה מלאה",
    "You said\nKesherAI#4 a\nGemini said\none\nYou said\nKesherAI#5 b\nGemini said\ntwo",
    "You said\nKesherAI#4 a\nYou said\nKesherAI#4 a\nthanks",
    "no labels here\nfirst line\nrest of the answer\nmail me@example.com at /home/someone/x or C:\\Users\\Name\\y",
    `Gemini said\nStart research\n[Research document]\n${"report ".repeat(40)}`,
    `Gemini said\n${"long ".repeat(700)}`,
  ];
  const elements = [side, [...side, `2: button "התחל מחקר"`], [...side, `3: button "Stop generating"`]];
  const answers = [
    "I've scheduled it for every day.", "Scheduled", "unscheduled", "תזמנתי את זה", "scheduled\ntasks: a", "scheduled\r  משימות :", "scheduled\n## Report", "scheduled\n#### deep",
    `scheduled ${"x".repeat(1500)}`, "I'll research it nightly", "plain answer",
  ];
  const paths: [string, string][] = [
    ["https://gemini.google.com/app/abc123", "abc123"], ["https://gemini.google.com/app/abc123//?q=1#h", "abc123"], ["https://gemini.google.com/u/1/app/abc123", "abc123"],
    ["https://gemini.google.com/u/123/app/abc123", "abc123"], ["https://gemini.google.com/app/abc124", "abc123"], ["not an address", "abc123"], ["", ""],
  ];
  const s = { prefix: "KesherAI research:", planOn: true, planPrefix: "KesherAI plan:" };
  const cases = [
    ...texts.flatMap((text) => elements.map((e) => {
      const p = page(text, e);
      return {
        kind: "page", text, elements: e, ...s,
        result: [deepResearchSeen(p), deepResearchPending(p), notReadyYet(p), firstUserMessage(p), pageHash(p), userMessages(p), mixedConversations(p, s),
          latestAnswer(p), latestAnswer(p, " first  line "), chatLoaded(p, "abc123")],
      };
    })),
    ...texts.flatMap((before) => texts.map((text) => ({ kind: "loaded", before, text, result: chatLoaded(page(text), "abc123", page(before)) }))),
    ...answers.map((answer) => ({ kind: "confirmation", answer, result: scheduleConfirmation(answer) })),
    ...paths.map(([url, id]) => ({ kind: "path", url, id, result: chatPathOk(url, id) })),
  ];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_4", cases);
  assert.deepEqual(readGolden("gemini_reader_4").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
