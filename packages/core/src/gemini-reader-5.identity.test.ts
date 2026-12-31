import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  answerBlocks, contentMatches, distinctiveWords, hashText, newLines, planItems, probeView, READER_DEFAULTS, reportOf, scrub,
  splitTasks, topLinks,
} from "./gemini-reader.js";

test("gemini reader part 5: Rust identity fixture", async () => {
  const page = (text: string, elements: string[] = []) => ({ url: "https://gemini.google.com/app/abc123", title: "", text, elements });
  const titles = [
    "KesherAI#4 Underwater whale songs", "KesherAI research: Battery chemistry batteries", "kesherai research:  sodium-ion c++ .net…",
    "מחקר: לוויתנים כחולים והגירה", "Compar…", "about which models research", "abc",
  ];
  const reports = ["", "Whale songs underwater are long.", "לוויתנים כחולים", "sodium-ion BATTERIES and chemistry"];
  const texts = [
    "", `1: x\nSidebar\nYou said\nKesherAI#4 a\nsecond\nthird\nGemini said\n# Report\nbody\nGemini said\nI've scheduled it.`,
    "no labels\nfirst line\nanswer text", "no labels\nscheduled", "Gemini said\nscheduled\n[Research document]\nthe document",
    `Gemini said\n${"y".repeat(300)}`,
  ];
  const lines: [string, string[] | null][] = [
    ["a\n\n b \n\u200f\na", null], ["a\nb\nc", [hashText("a").slice(0, 12)]], ["a\n a ", []], [Array.from({ length: 3005 }, (_, i) => `l${i}`).join("\n"), null],
  ];
  const scrubbed = ["mail a.b+c@ex-ample.co.il now", "/home/dana/x /Users/Dana Levi C:\\Users\\Dana\\a", "a@b", "שלום", ""];
  const links = ["see https://a.example/x. and http://b.example/(y) https://a.example/x, \"https://c.example\"", "none", Array.from({ length: 9 }, (_, i) => `https://h${i}.example`).join(" ")];
  const answers = [
    `{"tasks":[{"title":"  # - Build it ","size":"L","category":"ui"},{"title":"build IT","size":"S","category":"x"},{"title":5,"size":"XL","category":null},{"title":"","size":"S"},null,[1],{"title":{}}]}`,
    "```json\n{\"items\":[{\"title\":\"One\",\"category\":\"\",\"size\":\"S\",\"why\":\"because\"},{\"title\":[1,2],\"why\":7}]}\n```",
    `{"tasks":${JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ title: `t${i}`, why: "w" })))},"items":${JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ title: `t${i}` })))}}`,
    "broken", `{"other":1}`,
  ];
  const asked = async (fn: typeof splitTasks | typeof planItems, answer: string) => {
    const calls: unknown[] = [];
    const ask = async (system: string, user: string, schema: unknown, _signal: unknown, o?: { strict?: boolean }) => {
      calls.push([system, user, schema, !!o?.strict]);
      return answer;
    };
    const items = await fn(ask as never, "T", `body ${"z".repeat(13_000)}`.slice(0, answer === "broken" ? 20 : 13_000), new AbortController().signal);
    return [calls, items];
  };
  const prefix = READER_DEFAULTS.prefix;
  const cases = [
    ...titles.flatMap((title) => reports.map((report) => ({ kind: "words", title, report, prefix, result: [distinctiveWords(title), contentMatches(title, report)] }))),
    ...texts.map((text) => {
      const e = [`1: link "Sidebar" → /app/other01`];
      return { kind: "page", text, elements: e, result: [answerBlocks(page(text, e)), reportOf(page(text, e)), reportOf(page(text, e), "first line"), probeView(page(text, e))] };
    }),
    ...lines.map(([text, known]) => ({ kind: "newLines", text, known, result: newLines(text, known ?? undefined) })),
    ...scrubbed.map((text) => ({ kind: "scrub", text, result: [scrub(text), hashText(text)] })),
    ...links.map((text) => ({ kind: "links", text, result: [topLinks(text), topLinks(text, 2)] })),
    ...(await Promise.all(answers.map(async (answer) => ({ kind: "split", answer, result: await asked(splitTasks, answer) })))),
    ...(await Promise.all(answers.map(async (answer) => ({ kind: "plan", answer, result: await asked(planItems, answer) })))),
  ];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_5", cases);
  assert.deepEqual(readGolden("gemini_reader_5").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
