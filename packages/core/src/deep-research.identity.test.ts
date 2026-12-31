import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  assembleReport, cleanReason, collectSources, emptySections, endsCut, isHebrew, NO_SEARCH_NOTE, noSearchNote, REPORT_INCOMPLETE,
  reportTitle, reportWants, researchReport, RESEARCH_MINUTES, RESEARCH_PARTS, researchTask, writerBudget, writerMessages,
} from "./deep-research.js";

test("deep research pure parts: Rust identity fixture", async (t) => {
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
  const hit = (n: number) => ({ title: `T${n} [x]`, url: `https://example.com/${n}`, snippet: `snippet ${n}` });
  const plan = '```json\n{"parts": ["a  b", "a b", "", 3, "second", "third", "fourth"]}\n```';
  const long = "# T\n\nSummary [1].\n\n## Conclusion\n\nDone.";
  type Scenario = { name: string; question: string; replies: Array<[string, boolean?]>; hits?: number; fails?: string[]; page?: string; stop?: string };
  const scenarios: Scenario[] = [
    { name: "complete", question: "What is new?", replies: [[`<think>hm</think>\n ${plan}`], [`<think>x\ny</think> ${long}`]], hits: 9, page: "text\n\n  more " },
    { name: "no json", question: "  מה   חדש?  ", replies: [["no idea"], [long]], hits: 1, page: "עמוד" },
    { name: "no results", question: "q", replies: [["{}"]], fails: ["ddg: https://u:p@example.com/x?key=abc down", "ddg: again", "brave: 429", "plain words"] },
    { name: "nothing to read", question: "q", replies: [["{}"]], hits: 3, page: "  " },
    { name: "nothing at all", question: "q", replies: [["{"]] },
    { name: "empty report", question: "q", replies: [["{}"], ["<think>only</think>"]], hits: 1, page: "p" },
    { name: "cut then joined", question: "q", replies: [["{}"], ["# T\n\nIt stops at the", true], ["end of it."]], hits: 1, page: "p" },
    { name: "cut mid punctuation", question: "q", replies: [["{}"], ["# T\n\nOne, two,", true], ["three", true], [" four", true]], hits: 1, page: "p" },
    { name: "tasks added", question: "Give tasks, about 300 words", replies: [["{}"], [long], ["## Tasks\n\n- T1 x S"]], hits: 1, page: "p" },
    { name: "tasks never", question: "Give tasks", replies: [["{}"], [long], ["nothing."], [""]], hits: 1, page: "p" },
    { name: "empty sections", question: "q", replies: [["{}"], ["# T\n\n## A\n\n## B\n\ntext.\n\n## C\n"], ["## A\n\nfilled.\n\n## C\n\nfilled."]], hits: 1, page: "p" },
    { name: "stopped by the caller", question: "q", replies: [["{}"]], hits: 1, stop: "aborted" },
  ];
  const logs: string[] = [];
  t.mock.method(console, "info", (line: string) => void logs.push(line));
  for (const sc of scenarios) {
    const calls: unknown[] = [];
    logs.length = 0;
    const replies = [...sc.replies];
    const abort = new AbortController();
    if (sc.stop) abort.abort(new Error(sc.stop));
    let out: unknown;
    try {
      out = {
        report: await researchReport(sc.question, {
          model: (async (req: { messages: unknown; maxTokens: number }) => {
            calls.push({ model: req.messages, maxTokens: req.maxTokens });
            const [text, truncated] = replies.shift()!;
            return { text, truncated };
          }) as never,
          search: async (query) => {
            calls.push({ search: query });
            if (sc.fails) throw Object.assign(new Error("failed"), { failures: sc.fails });
            return Array.from({ length: sc.hits ?? 0 }, (_, n) => hit(n));
          },
          read: async (url) => {
            calls.push({ read: url });
            if (!sc.page) throw new Error("no page");
            return sc.page;
          },
        }, abort.signal),
      };
    } catch (e) {
      out = { error: (e as Error).message };
    }
    cases.push({ kind: "report", scenario: sc, result: { out, calls, logs: [...logs] } } as never);
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("deep_research", cases);
  assert.deepEqual(readGolden("deep_research").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
