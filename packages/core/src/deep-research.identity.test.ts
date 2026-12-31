import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  assembleReport, cleanReason, collectSources, emptySections, endsCut, isHebrew, NO_SEARCH_NOTE, noSearchNote, REPORT_INCOMPLETE,
  reportTitle, reportWants, RESEARCH_MINUTES, RESEARCH_PARTS, researchTask, writerBudget, writerMessages,
} from "./deep-research.js";

test("deep research pure parts: Rust identity fixture", () => {
  const texts = [
    "- [Whales [a]](https://a.example/x#top) and https://A.example/x/.\n- Title — https://b.example/page).\n2) Other: https://c.example\nSources: Named - http://d.example/q?a=1",
    "• שלום – https://e.example/ה\nsee https://f.example and more — https://g.example\nhttps://nodot\n[x](ftp://h.example) <https://i.example>\n" + Array.from({ length: 45 }, (_, i) => `https://s${i}.example`).join(" "),
    `[${"l".repeat(180)}](https://long.example) HTTPS://J.EXAMPLE/UP\n${"t".repeat(200)} - https://k.example`,
    "",
  ];
  const sources = [{ n: 1, url: "https://a.example", title: "A [1]" }, { n: 2, url: "https://b.example", title: "ב" }];
  const bodies = [
    "", "# The *title*\n\ntext\n\n## Sources\n\n- x", "intro\r\n### מקורות  \r\nrest", "##references\nx", "## Sources of error\nkept", "text\n# Later_title `x`",
    "## A\n\n## B\ntext\n## C\n### sub\n## D\n\n", "  ## E  \n  ## F", "ends with the", "ends with them", "a list,\n\n", "a dash —", "open (", "# heading to", "done.", "Look AT", "the\r\n",
  ];
  const questions = [
    "write 1,500 words", "1.200 מילים ## Tasks", "99 words", "100 words ##tasks", "9000 words", "12345678 words", "## Tasksx", "no numbers", `${"q".repeat(200)} 800 words`,
  ];
  const reasons = [
    "fetch https://user.example/path?key=abc failed", "bad TOKEN=abc123 and api-key=z apikey=y access_token=q auth=w mytoken=keep", "  many \n spaces  ", "", "x".repeat(100), "key=",
  ];
  const cases = [
    { kind: "words", result: [RESEARCH_PARTS, RESEARCH_MINUTES, REPORT_INCOMPLETE, NO_SEARCH_NOTE] },
    { kind: "task", question: "Q? שאלה", sub: "S", result: researchTask("Q? שאלה", "S") },
    ...texts.map((text) => ({ kind: "sources", text, result: collectSources([text, text]) })),
    ...bodies.map((body) => ({
      kind: "body", body, sources,
      result: [isHebrew(body), assembleReport(body, sources, false), assembleReport(body, sources, true), assembleReport(body, [], false), reportTitle(body, "the *question*"), endsCut(body), emptySections(body)],
    })),
    ...questions.map((question) => {
      const want = reportWants(question);
      const findings = [{ sub: "s1", text: "f".repeat(8100) }, { sub: "s2", text: "t" }];
      return {
        kind: "question", question, sources,
        result: [want, writerMessages(question, findings, sources, want), writerMessages(question, [], [], {}), writerBudget(want.words ?? 1200, false), writerBudget(want.words ?? 1200, true)],
      };
    }),
    ...[...reasons.map((r) => [r]), reasons, Array.from({ length: 9 }, (_, i) => `engine ${i} ${"y".repeat(60)}`), []].map((failures) => ({
      kind: "reasons", failures, result: [failures.map(cleanReason), noSearchNote(failures)],
    })),
  ];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("deep_research", cases);
  assert.deepEqual(readGolden("deep_research").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
