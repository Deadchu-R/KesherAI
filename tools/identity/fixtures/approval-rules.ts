/** Golden cases for approval_rules.rs (CP4.1): approval-rules.ts and ask-answers.ts. Made-up data only. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askAnswerVia, cleanAskAnswers } from "../../../packages/shared/src/ask-answers.js";
import { ruleAllows, targetMatches, toolMatches, type MatchableCall, type MatchableRule } from "../../../packages/core/src/approval-rules.js";
import { AskAnswers, answerKindOf, answerRecordOf } from "../../../packages/core/src/ask-answers.js";
import type { AskAction, AskMeta } from "../../../packages/core/src/ask-note.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const tools = ["run_command", "browser_click", "browser_", "browser_*", "*", "**", "", "read*", "read_file", "helper:run_command", "helper:*", "helper:browser_*", "helper:", "helper", "helper*", "אב*", "אבג"];
for (const rule of tools) for (const call of tools) add("tool", [rule, call], toolMatches(rule, call));

const targets = [
  undefined, "", "folder", "folder:", "folder:/", "folder://", "folder:/work/proj", "folder:/work/proj/", "folder:/work/proj//sub", "folder:/work/projx", "folder:/Work/Proj", "folder:/work/proj/../x", "folder:/work/proj/..x", "folder:/work/proj\\sub", "folder:D:/Work/Proj", "folder:d:\\work\\proj\\Sub", "folder:D:", "folder:work", "folder:/a\n/",
  "site:example.com", "site:*.example.com", "site:Example.COM.", "site:a.example.com", "site:badexample.com", "site:example.com:443", "site:.", "site:*.", "app:Notes", "app:NOTES", "app:notes ", "app:", "other:x", "other:", ":x", "x",
];
for (const pattern of targets) for (const value of targets) add("target", [pattern ?? null, value ?? null], targetMatches(pattern, value));

const now = Date.parse("2026-03-10T12:00:00.000Z");
const call: MatchableCall = { tool: "run_command", modelId: "m1", conversationId: "c1" };
const rule: MatchableRule = { tool: "run_command", scope: "everywhere" };
const allows = (r: MatchableRule, c: MatchableCall) => add("rule", { rule: r, call: c, now }, ruleAllows(r, c, now));
for (const scope of ["everywhere", "model", "conversation", "always", ""]) {
  for (const [modelId, conversationId] of [["m1", "c1"], ["m2", "c2"], [undefined, undefined]]) {
    allows({ ...rule, scope, ...(modelId ? { modelId, conversationId: conversationId! } : {}) }, call);
  }
}
for (const until of ["", "2026-03-10T11:59:59.999Z", "2026-03-10T12:00:00.000Z", "2026-03-10T12:00:00.001Z", "2026-03-10T12:00:01Z", "2026-03-10T14:00:00+02:00", "2026-03-10T15:00:00.5+02:00", "2026-03-10", "2026-03-11", "2027-01-01T00:00:00.000Z"]) {
  allows({ ...rule, until }, call);
}
for (const target of ["folder:/work/proj", "site:example.com"]) {
  for (const at of [undefined, "folder:/work/proj/a", "folder:/work", "site:a.example.com"]) allows({ ...rule, target }, { ...call, ...(at ? { target: at } : {}) });
}
const commands = [
  undefined, "", "   ", "git status", "  git \t status  ", "git status -s", "git statusx", "git", "GIT STATUS", "git status; rm x", "git status && rm x", "git status | more", "git status `x`", "git status $(x)", "git status $x", "git status > out.txt", "git status >> out.txt",
  "git status 2>&1", "git status >", "git status >  ", "git status > &2", "git status <(ls)", "git status < in.txt", "git status\nrm x", "git status\u2028-s", "git status\u00a0-s", "git status \u0085x", "git status >\u0085", "git status >\ufeffx", "git status & x", "git status x;", "git status אבג", "git status 😀",
];
for (const want of ["git status", " git   status ", "", "git status;", "echo a; echo b"]) {
  for (const command of commands) allows({ ...rule, command: want }, { ...call, ...(command === undefined ? {} : { command }) });
}
allows({ ...rule, tool: "browser_*" }, call);

for (const raw of ["watch", "ntfy", "phone", "Watch", "", undefined, 3]) for (const paired of [true, false]) add("via", [raw ?? null, paired], askAnswerVia(raw, paired));

const actions: AskAction[] = [
  { route: "quick-run", requestId: "r" },
  { route: "quick-cancel", requestId: "r" },
  { route: "quick-approve", convId: "c", requestId: "r", decision: "allow" },
  { route: "quick-approve", convId: "c", requestId: "r", decision: "deny" },
  { route: "quick-answer", convId: "c", questionId: "q", text: "yes" },
  { route: "quick-stop", taskId: "t" },
];
const metas: (AskMeta | undefined)[] = [undefined, {}, { title: "Run the tests?", risk: "high" }, { title: "להריץ?" }];
for (const [i, a] of actions.entries()) {
  add("kind", i, answerKindOf(a));
  for (const meta of metas) {
    for (const device of [undefined, "", "Phone one", "d".repeat(45)]) {
      const from = { via: "phone" as const, ...(device === undefined ? {} : { device }) };
      add("record", { action: i, meta: meta ?? null, from, ok: i % 2 === 0 }, answerRecordOf(a, meta, from, i % 2 === 0));
    }
  }
}

const day = 86_400_000;
const good = { at: now, kind: "approve", via: "watch", risk: "normal", title: "t", ok: true };
const lists: unknown[] = [
  null, {}, "x", [], [null, 1, "a", [], {}],
  [good, { ...good, at: now - 30 * day }, { ...good, at: now - 30 * day - 1 }, { ...good, at: now + day }, { ...good, at: "5" }, { ...good, at: now + 0.5 }],
  [{ ...good, kind: "nope" }, { ...good, via: "car" }, { ...good, kind: 1 }, { at: now, kind: "stop", via: "other" }],
  [{ ...good, device: "  Watch one  " }, { ...good, device: "   " }, { ...good, device: 4 }, { ...good, device: `${"d".repeat(39)} e` }, { ...good, risk: "HIGH" }, { ...good, risk: "high", ok: false }, { ...good, ok: 0 }, { ...good, title: 5 }, { ...good, title: "א".repeat(90), extra: true }],
  Array.from({ length: 60 }, (_, i) => ({ ...good, at: now - (i % 7) * 1000, title: `n${i}` })),
];
for (const list of lists) add("clean", { list, now }, cleanAskAnswers(list, now));

// The log as a whole: what is on disk, then presses; after each, the file's text and what `recent` gives.
const dir = mkdtempSync(join(tmpdir(), "kesher-answers-"));
const starts = [null, "not json", "{}", JSON.stringify([{ ...good, at: now - 1000, title: "old" }, { ...good, at: now - 40 * day }])];
for (const [n, start] of starts.entries()) {
  const file = join(dir, `${n}.json`);
  if (start !== null) writeFileSync(file, start);
  let clock = now;
  const log = new AskAnswers(file, () => clock);
  add("open", { start, now }, await log.recent());
  for (const [i, device] of ["Phone one", `${"d".repeat(39)} e`, "  "].entries()) {
    clock += 1000;
    const answer = answerRecordOf(actions[i]!, { title: `${i} ${"x".repeat(100)}` }, { via: "watch", device }, true);
    await log.record(answer);
    add("press", { answer, now: clock }, { file: readFileSync(file, "utf8"), recent: await log.recent() });
  }
}
rmSync(dir, { recursive: true, force: true });
writeGolden("approval-rules", cases);
