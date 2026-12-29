/**
 * R14 (the Rust port of the question router): `question_router.jsonl` records what this file's TypeScript answers for
 * made-up questions, rows and model answers, and `apps/kesherd/crates/kesher-core/tests/question_router.rs` must answer
 * the same. After an intended change, run this test with `KESHER_WRITE_FIXTURE=1` and commit the file.
 */
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { classifyQuestion, answerStatus, planRoute, contextFor, promptFor, vetAnswer, taskFromQuestion, type AskRow } from "./question-router.js";

const file = join(fileURLToPath(new URL("../../../", import.meta.url)), "apps/kesherd/crates/kesher-core/tests/fixtures/question_router.jsonl");

const small: AskRow[] = [
  { id: "t1", title: "Port the parser", status: "running", runBy: "claude" },
  { id: "t2", title: "Fix login crash", status: "failed", runBy: "codex" },
  { id: "t3", title: "Write the docs", status: "done" },
  { id: "R-20261228-5", title: "Question router", status: "waiting", runBy: "" },
  { id: "t4", title: "Clean the cache folder", status: "queued" },
  { id: "t5", title: "Half finished report", status: "partial", runBy: "claude" },
  { id: "t6", title: "בדיקת משימה בעברית", status: "deferred-quota" },
  { id: "t7", title: "Ask before deploy", status: "needs-approval", runBy: "claude" },
  { id: "t8", title: "x".repeat(130), status: "running" },
];
const many: AskRow[] = [
  ...Array.from({ length: 12 }, (_, i) => ({ id: `t${100 + i}`, title: `Running job ${i}`, status: "running", runBy: i % 2 ? "claude" : undefined })),
  ...Array.from({ length: 10 }, (_, i) => ({ id: `t${200 + i}`, title: `Queued job ${i}`, status: i % 3 ? "queued" : "waiting" })),
  ...Array.from({ length: 4 }, (_, i) => ({ id: `t${300 + i}`, title: `Old job ${i}`, status: "done" })),
];
const sets: Record<string, AskRow[]> = { small, many, none: [] };

const questions = [
  "what is running now", "What's going on?", "whats happening", "what ss going on", "what\nss happening", "working on what",
  "is anything stuck", "which tasks failed", "any errors", "what finished today", "is it done", "how many are waiting",
  "show the queue", "what is my quota", "how much usage remaining", "limit", "hello there", "", "   ",
  "add a dark mode", "please fix t12", "Address the issue", "building", "should we merge this", "decide now", "release it",
  "is it worth it", "compare A vs B", "A vs. B", "canvas", "versus", "which is better", "pros and cons", "process",
  "status of t1", "T1 and t2 and T1", "t123456", "t12345", "t1x", "xt1", "r-20261228-5 status", "R-20261228-5.", "r-2026122-5", "r-20261228-", "r-20261228-77x",
  "מה רץ עכשיו", "מה פעיל", "מה תקוע", "מה נכשל", "מה הסתיים", "מה בתור", "כמה מכסה נשאר", "תוסיף כפתור", "תתקן את t2", "האם כדאי להשוות", "תחליט", "מה עם t99",
  "מה רץ ו-t1", "הבדיקה של המשימה", "Running job 3", "cache folder status", "docs", "the", "ab cd", "ÇÀFÉ stuck", "İ running", "STUCK", "FIX", "Running",
  "line one\n  line two\t\tthree   ", "  padded ﻿", "x".repeat(79), "x".repeat(80), "x".repeat(81), "y".repeat(90) + " end", "tail 😀".repeat(20),
];

const envs = [
  { cpuReady: false, gpuLoaded: false, gameRunning: false },
  { cpuReady: true, gpuLoaded: false, gameRunning: false },
  { cpuReady: false, gpuLoaded: true, gameRunning: false },
  { cpuReady: false, gpuLoaded: true, gameRunning: true },
  { cpuReady: true, gpuLoaded: true, gameRunning: true },
];

const answers = [
  "", "  \n ", "NOT_IN_DATA", "Sure. NOT_IN_DATA", "t1 is running", "T1 is running; t2 failed", "t1 and t99", "R-20261228-5 waits", "r-20261228-6 waits", "nothing about task ids", "t123456 is not an id", "  padded answer\n",
  "NOT_IN_DATANOT_IN_DATA", " NOT_IN_DATA  ", "mix t1 NOT_IN_DATA",
];

function lines(): string[] {
  const out: unknown[] = [];
  for (const [name, rows] of Object.entries(sets)) out.push({ fn: "rows", name, rows });
  for (const q of questions) {
    const c = classifyQuestion(q);
    out.push({ fn: "classify", q, intent: c.intent, lang: c.lang, ids: c.ids });
    for (const name of Object.keys(sets)) {
      const rows = sets[name]!;
      const answer = answerStatus(c, rows);
      out.push({ fn: "status", q, rows: name, out: answer ?? null });
      const ctx = contextFor(c, q, rows);
      out.push({ fn: "context", q, rows: name, text: ctx.text, ids: ctx.ids });
    }
    const answered = answerStatus(c, small) !== undefined;
    for (const env of envs) for (const stronger of [false, true]) {
      const p = planRoute(c, answered, env, stronger);
      out.push({ fn: "plan", q, answered, ...env, stronger, route: p.route, he: p.why.he, en: p.why.en });
    }
    for (const open of [false, true]) {
      const p = promptFor(q, "DATA line", open);
      out.push({ fn: "prompt", q, data: "DATA line", open, system: p.system, user: p.user });
    }
    out.push({ fn: "task", q, ...taskFromQuestion(q) });
  }
  for (const text of answers) {
    for (const ids of [[], ["t1"], ["T1", "r-20261228-5"]]) {
      for (const open of [false, true]) out.push({ fn: "vet", text, ids, open, out: vetAnswer(text, ids, open) ?? null });
    }
  }
  return out.map((x) => JSON.stringify(x));
}

test("the question router still answers as recorded for the Rust port", async () => {
  const want = `${lines().join("\n")}\n`;
  if (process.env.KESHER_WRITE_FIXTURE) await writeFile(file, want);
  assert.equal((await readFile(file, "utf8")).replaceAll("\r\n", "\n"), want);
});
