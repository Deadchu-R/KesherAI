import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { answerStatus, classifyQuestion, contextFor, planRoute, promptFor, taskFromQuestion, vetAnswer } from "./question-router.js";
import type { AskClass, AskEnv, AskRow } from "./question-router.js";

/** The fixture the Rust port (kesher-core `question_router`) is checked against. Rewrite it with WRITE_FIXTURES=1. */
const FIXTURE = fileURLToPath(new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/question_router.jsonl", import.meta.url));

const QUESTIONS = [
  "what is running now?", "What's going on", "whats happening", "what😀s going on", "what\ns going on", "what is going on",
  "which tasks are stuck", "any failed?", "How much quota is left", "usage limit", "what finished today", "is t12 done",
  "T7 and t7 and R-20261228-76", "r-2026122-76", "r-202612281-76", "t123456", "t12345", "xt12", "t12_", "t1.", "(t9)", "t0 t00001",
  "add a button", "fix the bug", "address it", "prefix", "please implement this", "rewrite", "Create a task", "build",
  "decide for me", "should we merge", "pick one", "picK", "release notes", "deploy", "is it worth it", "A vs B", "avs", "vs", "compare them",
  "cons and pros", "considering", "better?", "queue status", "what is waiting", "backlog", "pending", "in progress", "active tasks",
  "working on what", "stuck and done", "blocked", "hung", "error in t5", "completed", "finish line", "limit", "remaining", "KELVIN Kick",
  "ſtuck", "İ stuck", "מה רץ עכשיו", "מה נתקע", "מה נגמר", "מה בתור", "מה נשאר במכסה", "האם כדאי", "תוסיף כפתור", "תחליט בשבילי", "מה עובד על t3",
  "שנה את זה", "ממתינות", "בהמתנה", "שגיאה ב-t4", "hello", "", "   ", "חבר'ה מה קורה", "good morning משימות",
];

const ROWS: AskRow[][] = [
  [],
  [{ id: "t1", title: "Fix the login page", status: "running", runBy: "claude" }],
  Array.from({ length: 12 }, (_, i) => ({ id: `t${i + 1}`, title: `Task number ${i + 1} about parsing`, status: i % 3 ? "done" : "running", ...(i % 2 ? { runBy: "kimi" } : {}) })),
  [
    { id: "T5", title: "Port the router", status: "failed", runBy: "" },
    { id: "r-20261228-76", title: "Rust port of question routing", status: "waiting" },
    { id: "t7", title: "Quota report", status: "deferred-quota", runBy: "agy" },
    { id: "t8", title: "x".repeat(120), status: "queued" },
    { id: "t9", title: "😀".repeat(60), status: "needs-approval", runBy: "claude" },
    { id: "t10", title: "Done thing", status: "partial" },
    { id: "t11", title: "Hebrew שער title משימה", status: "done" },
    { id: "t12", title: "Old", status: "archived" },
  ],
  Array.from({ length: 20 }, (_, i) => ({ id: `t${100 + i}`, title: `Queued job ${i}`, status: i < 10 ? "queued" : "failed" })),
];

const ENVS: AskEnv[] = [];
for (const cpuReady of [false, true]) for (const gpuLoaded of [false, true]) for (const gameRunning of [false, true]) ENVS.push({ cpuReady, gpuLoaded, gameRunning });

const TEXTS = [
  "Answer from t1 and T5.", "NOT_IN_DATA", "  NOT_IN_DATA  ", "t1 is running NOT_IN_DATA", "", "   ", " ﻿ ok  ", "No ids here", "r-20261228-76 done",
  "t99 is unknown", "(t1), t5.", "T1 only", "NOT_IN_DATANOT_IN_DATA", "see t1234567", "\u0085 x \u0085",
];

function lines(): string[] {
  const out: unknown[] = [];
  for (const q of QUESTIONS) {
    const c = classifyQuestion(q);
    out.push({ fn: "classify", in: { q }, out: c });
    for (const rows of ROWS) {
      out.push({ fn: "status", in: { q, rows }, out: answerStatus(c, rows) ?? null });
      out.push({ fn: "context", in: { q, rows }, out: contextFor(c, q, rows) });
    }
    out.push({ fn: "task", in: { q }, out: taskFromQuestion(q) });
    out.push({ fn: "prompt", in: { q, data: "Counts: done 1\nt1 | done | x", open: q.length % 2 === 0 }, out: promptFor(q, "Counts: done 1\nt1 | done | x", q.length % 2 === 0) });
  }
  const classes: AskClass[] = (["running", "finished", "stuck", "queue", "quota", "task", "code", "decision", "judgment", "unclear"] as const).map((intent) => ({ intent, lang: "en", ids: [] }));
  for (const c of classes) for (const env of ENVS) for (const answered of [false, true]) for (const stronger of [false, true]) out.push({ fn: "plan", in: { c, answered, env, stronger }, out: planRoute(c, answered, env, stronger) });
  for (const text of TEXTS) {
    for (const ids of [[], ["t1"], ["T5", "r-20261228-76"], ["t1", "t5", "t99"]]) {
      for (const open of [false, true]) out.push({ fn: "vet", in: { text, ids, open }, out: vetAnswer(text, ids, open) ?? null });
    }
  }
  const long = `${"word ".repeat(30)}end`;
  for (const q of [long, `  ${long}  `, "a\t\tb\n\nc", `a${"😀".repeat(40)}`, "x".repeat(80), "x".repeat(81), "　 spaced   out 　"]) out.push({ fn: "task", in: { q }, out: taskFromQuestion(q) });
  return out.map((x) => JSON.stringify(x));
}

test("the question router's answers match the fixture the Rust port is checked against", () => {
  const got = `${lines().join("\n")}\n`;
  if (process.env.WRITE_FIXTURES === "1" || !existsSync(FIXTURE)) writeFileSync(FIXTURE, got);
  assert.equal(readFileSync(FIXTURE, "utf8"), got, "run with WRITE_FIXTURES=1 to rewrite the fixture");
});
