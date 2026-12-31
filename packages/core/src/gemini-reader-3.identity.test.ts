import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  accountSeen, chatLinkRef, EXPAND_TEXT, findButton, messageKind, OPEN_REPORT, parseChats, RECENT_HEADER, RESEARCH_DOC,
  researchDocument, signedOut, stillWriting,
} from "./gemini-reader.js";

test("gemini reader part 3: Rust identity fixture", () => {
  const page = (text: string, elements: string[] = [], url = "https://gemini.google.com/app") => ({ url, title: "", text, elements });
  const elements = [
    [`3: button "Show more"`, `4: button "\u200fהצג עוד"`, `5: button "Open report"`, `6: link "Open" → /app/abc`],
    [`1: link "Whales" → https://gemini.google.com/app/abc123?x=1`, `2: link "a "b" c" → https://gemini.google.com/app/def456`, `7: link "x" → https://gemini.google.com/app/abc123/more`],
    [`1: button "Google Account: a (a@example.com)"`, `2: link "Google Accounts help"`],
    [`1: link "חשבון Google: א"`],
    [`1: link "Sign in" → https://accounts.google.com/x`],
    [`1: button "התחברות"`],
    [`1: button "Stop response"`],
    [`9: button "עצירת התשובה"`],
    [`x: button "Open"`, `button "Sign in"`],
    [],
  ];
  const texts = [
    "",
    "You said\nKesherAI#4 whales\nmore\nGemini said\nanswer",
    "אמרת\nDeep Research\nאמרת: KesherAI#5 plan\nהצגת תהליך החשיבה",
    "You said\nYou said KesherAI research: seas\nx",
    "You said\nSchedule this task: KesherAI#6 daily\nsecond",
    "You said\nSchedule this task: every day\nKesherAI#7 second\nthird",
    "You said\nSchedule this task: at nine KesherAI#8 rest\nGemini said",
    "You said\nhello\nKesherAI#9 late\nGemini said",
    "You said\na\nb\nc\nKesherAI#9 fourth",
    "You said\n[Research document]\nKesherAI#1 x",
    "Whales\nKesherAI research: seas\nfollowing",
    "schedule this task: see KesherAI plan: tides\nbody",
    "KesherAI#10\ntext",
    "intro\n\u200f[Research document] \r\n  Title\r\nbody  \r\n\n",
    "[Research document]",
  ];
  const s = { prefix: "KesherAI research:", planOn: true, planPrefix: "KesherAI plan:" };
  const names = ["Show more", "הרחב", "Open report", "פתיחת הדוח", "Recent", "צ'אטים אחרונים", "openly", ""];
  const cases = [
    { kind: "names", constant: RESEARCH_DOC, result: RESEARCH_DOC },
    ...names.map((label) => ({ kind: "buttonNames", label, result: [RECENT_HEADER.test(label), EXPAND_TEXT.test(label), OPEN_REPORT.test(label)] })),
    ...elements.map((e) => ({
      kind: "elements", elements: e,
      result: [findButton(page("", e), EXPAND_TEXT) ?? null, findButton(page("", e), OPEN_REPORT) ?? null, chatLinkRef(page("", e), "abc123") ?? null,
        chatLinkRef(page("", e), "def456") ?? null, accountSeen(page("", e)), stillWriting(page("", e)), signedOut(page("", e), []),
        signedOut(page("", e), [{ id: "a", title: "a", url: "a" }]), signedOut(page("", e, "HTTPS://accounts.google.com/x"), parseChats(page("", e)))],
    })),
    ...texts.flatMap((text) => [false, true].map((strict) => {
      const e = [`1: link "KesherAI research: seas" → /app/seas01`];
      return { kind: "messageKind", text, elements: e, strict, ...s, result: messageKind(page(text, e), s, { strict }) ?? null };
    })),
    ...texts.map((text) => ({ kind: "document", text, result: researchDocument(page(text)) })),
  ];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_3", cases);
  assert.deepEqual(readGolden("gemini_reader_3").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
