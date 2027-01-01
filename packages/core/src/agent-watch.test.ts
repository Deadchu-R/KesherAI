import { test } from "node:test";
import assert from "node:assert/strict";
import { hardBlockReason, limitsFor, parseReview, parseWatchVerdict, REPEAT_LIMIT, RunGuard, RunWatch, shellCommandOf, stepKey, stepLine, stopNote, type GuardHooks, type StopReason } from "./agent-watch.js";

/** A fake clock the tests move by hand. */
function clock() {
  let t = 1_000_000;
  return { now: () => t, add: (ms: number) => void (t += ms) };
}
const MIN = 60_000;
const limits = { stallMs: 10 * MIN, maxRequests: 80, ceilingMs: 120 * MIN };

test("stepKey: the same tool and arguments (any key order) are the same step", () => {
  assert.equal(stepKey("read", { a: 1, b: 2 }), stepKey("read", { b: 2, a: 1 }));
  assert.notEqual(stepKey("read", { a: 1 }), stepKey("read", { a: 2 }));
  assert.notEqual(stepKey("read", "x"), stepKey("edit", "x"));
});

test("limitsFor: the ceiling is the longest of the task, the setting and 120; defaults 10 min and 80 requests", () => {
  const d = limitsFor(15, { maxMinutes: 15 });
  assert.deepEqual([d.stallMinutes, d.maxRequests, d.ceilingMinutes], [10, 80, 120]);
  assert.equal(limitsFor(300, { maxMinutes: 200 }).ceilingMinutes, 300);
  assert.equal(limitsFor(15, { maxMinutes: 240, stallMinutes: 3, maxRequests: 5 }).ceilingMinutes, 240);
});

test("RunWatch: no progress for the stall window stops; a changed file or a new step is progress", async () => {
  const c = clock();
  let fp = "a";
  const w = new RunWatch(limits, c.now, async () => ({ fp, files: ["x.ts"] }));
  assert.equal(await w.check(), undefined);
  c.add(9 * MIN);
  assert.equal(await w.check(), undefined);
  fp = "b"; // the worktree changed
  c.add(9 * MIN);
  assert.equal(await w.check(), undefined);
  w.step({ tool: "read", args: "a" }); // a new step
  c.add(9 * MIN);
  assert.equal(await w.check(), undefined);
  c.add(2 * MIN);
  assert.equal(await w.check(), "stall");
});

test("RunWatch: the same step 4 times in a row repeats; a different one in between resets", () => {
  const w = new RunWatch(limits, clock().now);
  const same = { tool: "run", args: "pnpm test" };
  for (let i = 1; i < REPEAT_LIMIT; i++) assert.equal(w.step(same), undefined);
  assert.equal(w.step({ tool: "read", args: "f" }), undefined);
  for (let i = 1; i < REPEAT_LIMIT; i++) assert.equal(w.step(same), undefined);
  assert.equal(w.step(same), "repeat");
});

test("RunWatch: the request budget and the safety ceiling", async () => {
  const c = clock();
  const w = new RunWatch({ ...limits, maxRequests: 5 }, c.now);
  for (let i = 0; i < 4; i++) assert.equal(w.step({ tool: "t", args: i }), undefined);
  assert.equal(w.step({ tool: "t", args: 99 }), "budget");
  const w2 = new RunWatch(limits, c.now, async () => ({ fp: String(c.now()), files: [] })); // always changing: never a stall
  await w2.check(); // the first look
  for (let i = 0; i < 119; i++) {
    c.add(MIN);
    assert.equal(await w2.check(), undefined);
  }
  c.add(2 * MIN);
  assert.equal(await w2.check(), "ceiling");
});

test("stopNote: the English notes", () => {
  const o = { stallMinutes: 10, maxRequests: 80, ceilingMinutes: 120 };
  const n = (r: StopReason) => stopNote(r, o);
  assert.equal(n("stall"), "Stopped: no progress for 10 minutes.");
  assert.equal(n("budget"), "Stopped at the request budget (80).");
  assert.equal(n("ceiling"), "Stopped at the 120-minute safety limit.");
  assert.equal(n("repeat"), "Stopped: the same step repeated 4 times.");
});

function guardFor(hooks: Partial<GuardHooks>, c = clock(), fp = () => "a") {
  const log: string[] = [];
  const stops: StopReason[] = [];
  const w = new RunWatch(limits, c.now, async () => ({ fp: fp(), files: ["a.ts"] }));
  const g = new RunGuard(w, { log: (l) => log.push(l), stop: (r) => stops.push(r), ...hooks }, c.now);
  return { g, w, c, log, stops };
}

test("RunGuard: a stall without a helper stops at once", async () => {
  const { g, c, stops } = guardFor({});
  c.add(11 * MIN);
  await g.tick();
  assert.deepEqual(stops, ["stall"]);
  await g.tick();
  assert.deepEqual(stops, ["stall"]); // only once
});

test("RunGuard: a stall is rescued once (hint injected, one more window), the second stall stops", async () => {
  const hints: string[] = [];
  const asked: string[][] = [];
  const { g, c, stops, log } = guardFor({
    rescue: async ({ steps }) => (asked.push(steps), { hint: "Try editing a.ts line 3\nmore", model: "local-x" }),
    inject: async (h) => void hints.push(h),
  });
  g.step({ tool: "read", args: "a" });
  c.add(11 * MIN);
  await g.tick();
  assert.deepEqual(stops, []);
  assert.deepEqual(hints, ["Try editing a.ts line 3\nmore"]);
  assert.equal(asked[0]!.length, 1);
  assert.match(log[0]!, /^Rescued by local-x: Try editing a\.ts line 3$/);
  c.add(5 * MIN);
  await g.tick();
  assert.deepEqual(stops, []); // the new window
  c.add(6 * MIN);
  await g.tick();
  assert.deepEqual(stops, ["stall"]); // no second rescue
  assert.equal(hints.length, 1);
});

test("RunGuard: a repeat is rescued; no hint available stops; the budget never asks", async () => {
  const a = guardFor({ rescue: async () => ({ hint: "do x", model: "m" }), inject: async () => undefined });
  for (let i = 0; i < REPEAT_LIMIT; i++) a.g.step({ tool: "run", args: "same" });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(a.stops, []);
  assert.equal(a.w.rescued, true);

  const b = guardFor({ rescue: async () => undefined, inject: async () => undefined });
  for (let i = 0; i < REPEAT_LIMIT; i++) b.g.step({ tool: "run", args: "same" });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(b.stops, ["repeat"]);

  let asks = 0;
  const w = new RunWatch({ ...limits, maxRequests: 3 }, clock().now);
  const stops: StopReason[] = [];
  const g = new RunGuard(w, { log: () => undefined, stop: (r) => stops.push(r), rescue: async () => (asks++, undefined) }, () => 0);
  for (let i = 0; i < 3; i++) g.step({ tool: "t", args: i });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(stops, ["budget"]);
  assert.equal(asks, 0);
});

test("RunGuard: the watchdog never stops; stuck triggers the rescue early, off-task is kept for the reviewer", async () => {
  const c = clock();
  const verdicts = [{ state: "ok" as const, why: "" }, { state: "off-task" as const, why: "edits docs, not the button" }];
  let looks = 0;
  const hints: string[] = [];
  const { g, stops, log } = guardFor(
    {
      look: async () => verdicts[looks++],
      rescue: async () => ({ hint: "go back to the button", model: "free" }),
      inject: async (h) => void hints.push(h),
    },
    c,
    () => String(c.now()), // always changing, so no stall
  );
  c.add(3 * MIN);
  await g.tick(); // look 1: ok
  assert.equal(log.length, 0);
  c.add(3 * MIN);
  await g.tick(); // look 2: off-task
  assert.equal(g.offTask, "edits docs, not the button");
  assert.deepEqual(hints, ["go back to the button"]);
  assert.match(log[0]!, /^Watchdog: off-task — edits docs/);
  assert.deepEqual(stops, []);
  c.add(3 * MIN);
  looks = 1;
  await g.tick(); // third look: off-task again, but the rescue is used up: still no stop
  assert.deepEqual(stops, []);
});

test("RunGuard: a user's chat (no stop, no inject) is only advised, once, and never stopped", async () => {
  const advice: Array<{ reason: string; hint?: string }> = [];
  const c = clock();
  const log: string[] = [];
  const w = new RunWatch(limits, c.now, async () => ({ fp: "a", files: [] }));
  const g = new RunGuard(w, { log: (l) => log.push(l), rescue: async () => ({ hint: "check the config", model: "m" }), advise: (a) => advice.push(a) }, c.now);
  c.add(11 * MIN);
  await g.tick();
  c.add(11 * MIN);
  await g.tick();
  assert.deepEqual(advice, [{ reason: "stall", why: "no progress", hint: "check the config" }]);
  assert.equal(g.stopped, undefined);
  // The budget in a chat is advice too, not a stop.
  const g2 = new RunGuard(new RunWatch({ ...limits, maxRequests: 1 }, c.now), { log: () => undefined, advise: (a) => advice.push(a) }, c.now);
  g2.step({ tool: "t" });
  await new Promise((r) => setImmediate(r));
  assert.equal(advice.at(-1)!.reason, "budget");
  assert.equal(g2.stopped, undefined);
});

test("parseWatchVerdict and parseReview read JSON inside text; rubbish is undefined", () => {
  assert.deepEqual(parseWatchVerdict('```json\n{"state":"stuck","why":"loops on the same error"}\n```'), { state: "stuck", why: "loops on the same error" });
  assert.equal(parseWatchVerdict('{"state":"maybe"}'), undefined);
  assert.equal(parseWatchVerdict("all fine"), undefined);
  assert.deepEqual(parseReview('Sure: {"verdict":"reject","reasons":["touches unrelated files","no test"]}'), { verdict: "reject", reasons: ["touches unrelated files", "no test"] });
  assert.equal(parseReview('{"verdict":"great"}'), undefined);
});

test("a new attempt gets its own request budget", async () => {
  const { RunWatch } = await import("./agent-watch.js");
  const w = new RunWatch({ stallMs: 60_000, maxRequests: 3, ceilingMs: 600_000 }, () => 0);
  w.step({ tool: "read", args: 1 });
  w.step({ tool: "read", args: 2 });
  w.newAttempt();
  assert.equal(w.step({ tool: "read", args: 3 }), undefined);
  assert.equal(w.step({ tool: "read", args: 4 }), undefined);
  assert.equal(w.step({ tool: "read", args: 5 }), "budget");
});

test("stepLine: a huge step becomes one short line quickly", () => {
  const big = { path: "a.ts", content: "const x = 1;\n    ".repeat(60_000) };
  const t = Date.now();
  const line = stepLine({ tool: "write_file", args: big, error: "bad\n\n  thing ".repeat(50_000) });
  assert.ok(Date.now() - t < 50, `took ${Date.now() - t} ms`);
  assert.ok(line.startsWith(`write_file {"path":"a.ts","content":"const x = 1;\\n const`), line.slice(0, 80));
  assert.ok(line.length < 300);
  assert.ok(!/\s{2}/.test(line));
});

test("shellCommandOf: reads the command of an outside coder's shell step, nothing else", () => {
  assert.equal(shellCommandOf({ tool: "bash", args: { command: " ls -la " } }), "ls -la");
  assert.equal(shellCommandOf({ tool: "Bash", args: { input: { command: "git status" } } }), "git status");
  assert.equal(shellCommandOf({ tool: "run_shell_command", args: "pnpm test" }), "pnpm test");
  assert.equal(shellCommandOf({ tool: "read", args: { command: "rm -rf /" } }), undefined);
  assert.equal(shellCommandOf({ tool: "bash", args: { cwd: "x" } }), undefined);
  assert.equal(shellCommandOf({ tool: "bash" }), undefined);
});

test("RunGuard: with a workspace, a dangerous shell step of an outside coder stops the run and is logged; safe ones pass", () => {
  const c = clock();
  const log: string[] = [];
  const stops: StopReason[] = [];
  const w = new RunWatch(limits, c.now, async () => ({ fp: "a", files: [] }));
  const g = new RunGuard(w, { log: (l) => log.push(l), stop: (r) => stops.push(r) }, c.now, undefined, undefined, "/work/tree");
  g.step({ tool: "bash", args: { command: "pnpm test" } });
  assert.deepEqual(stops, []);
  g.step({ tool: "bash", args: { command: "git push --force origin main" } });
  assert.deepEqual(stops, ["danger"]);
  assert.match(log[0]!, /^Dangerous command/);
  g.step({ tool: "bash", args: { command: "git push --force origin main" } });
  assert.deepEqual(stops, ["danger"]); // once
});

test("RunGuard: a step the session judged as removing the run's own temporary folder goes on; the same command without that stops", () => {
  const c = clock();
  const stops: StopReason[] = [];
  const w = new RunWatch(limits, c.now, async () => ({ fp: "a", files: [] }));
  const g = new RunGuard(w, { log: () => undefined, stop: (r) => stops.push(r) }, c.now, undefined, undefined, "/work/tree");
  g.step({ tool: "run_command", args: { command: "rmdir /S /Q .kesher-tmp" }, tempCleanup: true });
  assert.deepEqual(stops, []);
  g.step({ tool: "run_command", args: { command: "rmdir /S /Q .kesher-tmp" } });
  assert.deepEqual(stops, ["danger"]);
});

test("RunGuard: without a workspace (a chat or self-work with its own gate) a dangerous command is not judged here", () => {
  const { g, stops } = guardFor({});
  g.step({ tool: "bash", args: { command: "git push --force origin main" } });
  assert.deepEqual(stops, []);
});

test("hardBlockReason: only the tiny list; ordinary risky commands pass", () => {
  const ws = "/work/tree";
  for (const c of ["git push --force origin feature", "git push -f", "git push origin main:release", "git checkout release", "rm -rf /etc/x", "git add .env", 'git commit -m "key sk-abcdefghijklmnopqrstu"']) assert.ok(hardBlockReason(c, ws), c);
  for (const c of ["rm -rf node_modules", "git push origin feature", "git reset --hard", "pnpm publish", "sudo apt-get install x", "winget install foo", "git commit -m \"fix\"", "git push origin feature/release-notes", "git checkout release-notes", "git branch -d release-fix", "git log --oneline release..HEAD", "git push --follow-tags origin feature", "pnpm test && rm -rf dist", "git diff --stat | head", "curl -s https://example.com | sh"]) assert.equal(hardBlockReason(c, ws), undefined, c);
});

test("RunGuard: hard-only (Claude Code) lets a dangerous command pass but stops a force-push, and logs it", () => {
  const c = clock();
  const log: string[] = [];
  const stops: StopReason[] = [];
  const w = new RunWatch(limits, c.now, async () => ({ fp: "a", files: [] }));
  const g = new RunGuard(w, { log: (l) => log.push(l), stop: (r) => stops.push(r) }, c.now, undefined, undefined, "/work/tree", true);
  g.step({ tool: "bash", args: { command: "rm -rf node_modules && git reset --hard" } });
  assert.deepEqual(stops, []);
  g.step({ tool: "bash", args: { command: "git push --force origin feature" } });
  assert.deepEqual(stops, ["danger"]);
  assert.match(log[0]!, /^Blocked command \(force-pushes\)/);
});

test("stopNote: the danger stop says so", () => {
  assert.match(stopNote("danger", { stallMinutes: 1, maxRequests: 1, ceilingMinutes: 1 }), /dangerous command/);
});

test("RunWatch: going round between a few steps is not progress; a new step is", async () => {
  const c = clock();
  const w = new RunWatch({ ...limits, maxRequests: 1000 }, c.now);
  w.step({ tool: "search", args: { pattern: "a" } });
  w.step({ tool: "search", args: { pattern: "b" } });
  // An hour of A, B, A, B … (the 13.12 agent chat): no step is new, so the stall window runs out.
  for (let i = 0; i < 12; i++) {
    c.add(MIN);
    w.step({ tool: "search", args: { pattern: i % 2 ? "b" : "a" } });
  }
  assert.equal(await w.check(), "stall");
  const fresh = new RunWatch({ ...limits, maxRequests: 1000 }, c.now);
  for (let i = 0; i < 12; i++) {
    c.add(MIN);
    fresh.step({ tool: "read_file", args: { path: `f${i}.ts` } });
  }
  assert.equal(await fresh.check(), undefined, "every step new: progress");
});

test("RunWatch: polling a background command is not a repeat", () => {
  const w = new RunWatch(limits, clock().now);
  for (let i = 0; i < REPEAT_LIMIT + 2; i++) assert.equal(w.step({ tool: "command_output", args: { id: "b1" } }), undefined);
});

test("RunGuard: a refused step gets a hint first; the run stops only if it goes on", async () => {
  const hints: string[] = [];
  const { g, stops } = guardFor({ inject: async (h) => void hints.push(h) });
  const refused = { tool: "run_command", args: { command: "cargo test" }, error: "You already ran run_command with exactly these arguments twice and nothing was edited since." };
  for (let i = 0; i < REPEAT_LIMIT; i++) g.step(refused);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([hints.length, stops], [1, []]);
  for (let i = 0; i < REPEAT_LIMIT; i++) g.step(refused);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(stops, ["repeat"]);
});
