/** Golden cases for apps/kesherd/crates/kesher-core/tests/pre_search.rs. Made-up data only. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isSearchQuery } from "../../agent/src/system-tools.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { asksToBrowse } from "./chat-tool-groups.js";

/** A copy of the inline lines in conversations.ts that decide the search before a turn. */
function preSearch(text: string, web: boolean, guest: boolean): string | null {
  const aboutProject = /^\s*\[[^\]\n]{0,40}project:/i.test(text);
  const typed = text.replace(/^\s*\[[^\]\n]{1,300}\]\s*/, "").replace(/\s+/g, " ").trim();
  return !guest && web && !aboutProject && !asksToBrowse(typed) && isSearchQuery(typed.slice(0, 200)) ? typed.slice(0, 200) : null;
}

const texts = [
  "", "   ", "weather in Haifa", "מזג אוויר בחיפה", "create a picture of a cat", "Please write a poem", "please  make it",
  "creative ideas for dinner", "createé", "generate", "design: a logo", "תיצור לי תמונה", "צור קשר", "צורה של משולש",
  "כתובת הדואר בעיר", "תכתוב, שיר", "one two three four five six seven eight nine ten eleven twelve",
  "one two three four five six seven eight nine ten eleven twelve thirteen", "open https://example.com",
  "תפתח את example.com", "[Unity project: Demo — C:\\demo] add a cube", "  [Demo Project: x] hello", "[note] news today",
  "[] news today", `[${"a".repeat(300)}] news`, `[${"a".repeat(301)}] news`, "[two\nlines] news", "[open news",
  "\uFEFF [note]\t\tnews\n\ntoday", "a".repeat(250),
];

test("pre_search identity", () => {
  const cases: unknown[] = [];
  for (const text of texts) {
    cases.push({ text, web: true, guest: false, query: isSearchQuery(text), out: preSearch(text, true, false) });
  }
  for (const [web, guest] of [[false, false], [true, true], [false, true]] as const) {
    cases.push({ text: "weather", web, guest, query: true, out: preSearch("weather", web, guest) });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("pre_search", cases);
  assert.deepEqual(readGolden("pre_search").map((v: unknown) => JSON.stringify(v)), cases.map((v) => JSON.stringify(v)));
});
