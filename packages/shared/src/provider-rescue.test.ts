import { test } from "node:test";
import assert from "node:assert/strict";
import { localAllowedNow, NEEDS_RUN_WAIT_MS, planRescue, rescueAsk, rescueBlock, rescueKey, type RescueContext, type RescueTask } from "./provider-rescue.js";
import { FAILOVER_DEFAULTS, type ExecutorRoom } from "./quota-failover.js";

const night: RescueContext = { now: new Date(2026, 11, 20, 23, 30), gameRunning: false };
const day: RescueContext = { now: new Date(2026, 11, 20, 14, 0), gameRunning: false };
const task = (o: Partial<RescueTask> = {}): RescueTask => ({ id: "t1", title: "Fix the thing", kind: "code", size: "S", risk: "low", status: "waiting", executor: "auto", runBy: "opencode", relayOk: true, trainOk: true, sensitive: false, ...o });
const open: ExecutorRoom = { open: true };
const rooms = (o: Partial<Record<string, ExecutorRoom>> = {}) => ({
  opencode: { open: false, until: 9_000 },
  ghostcli: { open: true, relay: true },
  gemini: { open: true, training: true },
  "gemini-code": { open: true, training: true, maxSize: "M" as const },
  local: open,
  antigravity: { open: true, needsTap: true },
  ...o,
});

test("the local model: only 23:00-08:00 and never while a game runs", () => {
  assert.equal(localAllowedNow(night), true);
  assert.equal(localAllowedNow(day), false);
  assert.equal(localAllowedNow({ now: new Date(2026, 11, 21, 7, 59), gameRunning: false }), true);
  assert.equal(localAllowedNow({ now: new Date(2026, 11, 21, 8, 0), gameRunning: false }), false);
  assert.equal(localAllowedNow({ ...night, gameRunning: true }), false);
});

test("a stuck provider's task is proposed to the open provider; nothing is moved by the plan", () => {
  const p = planRescue([task()], rooms(), day);
  assert.equal(p.proposals.length, 1);
  assert.deepEqual({ from: p.proposals[0]!.from, to: p.proposals[0]!.to, why: p.proposals[0]!.why, back: p.proposals[0]!.back }, { from: "opencode", to: "ghostcli", why: "quota", back: 9_000 });
});

test("a task with sensitive words never goes to GhostCLI", () => {
  const t = task({ sensitive: true, relayOk: false, trainOk: false });
  assert.match(rescueBlock(t, "ghostcli", rooms().ghostcli, day) ?? "", /never goes to GhostCLI/);
  const p = planRescue([t], rooms({ antigravity: { open: true, needsTap: true } }), day);
  assert.equal(p.proposals.length, 0);
  assert.equal(p.held[0]!.id, "t1");
});

test("research goes only to the free Gemini key", () => {
  const t = task({ kind: "research", runBy: "gemini" });
  const stuck = rooms({ gemini: { open: false, training: true } });
  const p = planRescue([t], stuck, day);
  assert.equal(p.proposals.length, 0);
  assert.match(p.held[0]!.why, /free Gemini/);
  const other = task({ kind: "research", runBy: "ghostcli" });
  assert.equal(planRescue([other], rooms({ ghostcli: { open: false, relay: true } }), day).proposals[0]!.to, "gemini");
});

test("the local model is a target only at night and not during a game", () => {
  const only = rooms({ ghostcli: { open: false, relay: true }, gemini: { open: false, training: true }, "gemini-code": { open: false } });
  assert.equal(planRescue([task()], only, day).proposals.length, 0);
  assert.equal(planRescue([task()], only, { ...night, gameRunning: true }).proposals.length, 0);
  assert.equal(planRescue([task()], only, night).proposals[0]!.to, "local");
});

test("Antigravity tasks go to GhostCLI after the wait, never to anything else, and never TO Antigravity", () => {
  const t = task({ runBy: "antigravity", waitedMs: NEEDS_RUN_WAIT_MS });
  const p = planRescue([t], rooms(), day);
  assert.equal(p.proposals[0]!.to, "ghostcli");
  assert.equal(p.proposals[0]!.why, "needs-run");
  assert.equal(planRescue([task({ runBy: "antigravity", waitedMs: 60_000 })], rooms(), day).proposals.length, 0);
  const noGhost = rooms({ ghostcli: { open: false, relay: true } });
  assert.equal(planRescue([t], noGhost, day).proposals.length, 0);
  assert.match(rescueBlock(task(), "antigravity", open, day) ?? "", /nothing moves to Antigravity/);
});

test("a provider whose runs keep failing is stuck, and a failing provider is never a target", () => {
  const failing = rooms({ opencode: { open: true, failing: true } });
  assert.equal(planRescue([task()], failing, day).proposals[0]!.why, "failing");
  const badTarget = rooms({ ghostcli: { open: true, relay: true, failing: true }, gemini: { open: false, training: true }, "gemini-code": { open: false } });
  assert.equal(planRescue([task()], badTarget, day).proposals.length, 0);
});

test("tasks that must stay: running, only-this, Claude's agent, moved too often, failover off", () => {
  const all = [task({ id: "a", status: "running" }), task({ id: "b", onlyThis: true }), task({ id: "c", runBy: "opus" }), task({ id: "d", moves: 3 })];
  assert.equal(planRescue(all, rooms({ opus: { open: false } }), day).proposals.length, 0);
  assert.equal(planRescue([task()], rooms(), day, { ...FAILOVER_DEFAULTS, enabled: false }).proposals.length, 0);
});

test("the ask groups tasks, names the rule outcome, and is stable per state", () => {
  const p = planRescue([task({ id: "x1" }), task({ id: "x2" })], rooms(), day);
  assert.equal(p.proposals.length, 1);
  const text = rescueAsk(p)!;
  assert.match(text, /OpenCode Go is out of quota: move 2 tasks to GhostCLI/);
  assert.match(text, /להעביר/);
  assert.equal(rescueKey(p.proposals[0]!), "opencode>ghostcli:x1,x2");
  assert.equal(rescueAsk({ proposals: [], held: [] }), undefined);
});
