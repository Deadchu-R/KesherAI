import { test } from "node:test";
import assert from "node:assert/strict";
import { detectLimit, limitRows, limitSwitchLine, limitUntil, pickLimitFallback, pruneLimits, rememberLimit, withLimits } from "./limit-fallback.js";
import { FAILOVER_DEFAULTS, type ExecutorRoom, type FailoverTask } from "./quota-failover.js";

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const task = (o: Partial<FailoverTask> = {}): FailoverTask => ({ kind: "code", size: "M", risk: "low", status: "waiting", executor: "auto", runBy: "ghostcli", relayOk: true, trainOk: true, sensitive: false, ...o });
const open: ExecutorRoom = { open: true };
const rooms = (o: Record<string, ExecutorRoom> = {}) => ({ ghostcli: { open: true, relay: true }, opencode: open, antigravity: { open: true, needsTap: true }, "gemini-code": { open: true, training: true }, local: open, ...o });

test("detectLimit: 429, quota, session limit and the reset the text gives", () => {
  assert.deepEqual(detectLimit("HTTP 429 too many requests", NOW, 429), { kind: "rate", until: NOW + 5 * 60_000, estimated: true });
  assert.deepEqual(detectLimit("rate limit, retry-after: 120", NOW), { kind: "rate", until: NOW + 120_000, estimated: false });
  assert.deepEqual(detectLimit("Quota exceeded. Please try again in 1h35m", NOW), { kind: "quota", until: NOW + 95 * 60_000, estimated: false });
  assert.equal(detectLimit("You've hit your session limit", NOW)?.kind, "session");
  const clock = detectLimit("usage limit reached, resets at 5pm", NOW);
  assert.equal(clock?.until, Date.UTC(2026, 11, 9, 17, 0));
  assert.equal(clock?.estimated, true);
  assert.equal(detectLimit("resets 9:30 am", NOW)?.until, undefined);
});

test("detectLimit: other errors and concurrency are not limits; waits are bounded", () => {
  assert.equal(detectLimit("ECONNRESET", NOW), undefined);
  assert.equal(detectLimit(undefined, NOW), undefined);
  assert.equal(detectLimit("concurrent request limit", NOW), undefined);
  assert.equal(detectLimit("rate limit, retry after 99999999 s", NOW)?.until, NOW + 7 * 86_400_000);
});

test("memory: kept until the reset, never shortened, dropped after, bad entries ignored", () => {
  let m = rememberLimit(undefined, "ghostcli", { kind: "quota", until: NOW + 3_600_000, estimated: false }, NOW);
  assert.equal(limitUntil(m, "ghostcli", NOW + 1000), NOW + 3_600_000);
  m = rememberLimit(m, "ghostcli", { kind: "rate", until: NOW + 60_000, estimated: true }, NOW);
  assert.equal(m.ghostcli?.until, NOW + 3_600_000);
  assert.equal(limitUntil(m, "ghostcli", NOW + 3_600_001), undefined);
  assert.deepEqual(pruneLimits(m, NOW + 3_600_001), {});
  assert.deepEqual(pruneLimits({ opencode: { until: "x" }, local: null, ghostcli: { kind: "bad", until: NOW + 5 } }, NOW), {});
  assert.equal(limitRows(m, NOW, { ghostcli: "GhostCLI" })[0]?.name, "GhostCLI");
});

test("a remembered limit closes the provider even when its own counters look open, and the task moves on", () => {
  const m = rememberLimit(undefined, "ghostcli", { kind: "quota", until: NOW + 600_000, estimated: false }, NOW);
  assert.equal(withLimits(rooms(), m, NOW).ghostcli.open, false);
  const d = pickLimitFallback(task(), rooms(), m, NOW);
  assert.deepEqual(d, { action: "move", to: "opencode", back: NOW + 600_000 });
  // After the reset it is open again and the task stays.
  assert.equal(pickLimitFallback(task(), rooms(), m, NOW + 700_000).action, "stay");
});

test("the next provider that also hit a limit is skipped until its reset", () => {
  let m = rememberLimit(undefined, "ghostcli", { kind: "rate", until: NOW + 60_000, estimated: true }, NOW);
  m = rememberLimit(m, "opencode", { kind: "quota", until: NOW + 90_000, estimated: true }, NOW);
  const d = pickLimitFallback(task(), rooms(), m, NOW);
  assert.equal(d.action === "move" ? d.to : "", "gemini-code");
});

test("allowed set: a security task is never moved to Antigravity by itself, a relay-unsafe task skips GhostCLI, never outside the order", () => {
  const m = rememberLimit(undefined, "opencode", { kind: "quota", until: NOW + 60_000, estimated: true }, NOW);
  const sensitive = pickLimitFallback(task({ runBy: "opencode", sensitive: true, trainOk: false }), rooms(), m, NOW);
  assert.notEqual(sensitive.action === "move" ? sensitive.to : "", "antigravity");
  assert.equal(pickLimitFallback(task({ runBy: "opencode", sensitive: true, trainOk: false }), rooms({ antigravity: { open: false, needsTap: true } }), m, NOW).action, "stay");
  const noRelay = pickLimitFallback(task({ runBy: "opencode", relayOk: false }), rooms(), m, NOW);
  assert.notEqual(noRelay.action === "move" ? noRelay.to : "", "ghostcli");
  // Research never reaches OpenCode Go or the local model.
  const r = pickLimitFallback(task({ kind: "research", runBy: "gemini" }), { gemini: { open: true, training: true }, opencode: open, local: open }, rememberLimit(undefined, "gemini", { kind: "quota", until: NOW + 60_000, estimated: true }, NOW), NOW);
  assert.equal(r.action, "stay");
});

test("the switch off keeps the task where it is; the line names both providers and the return", () => {
  const m = rememberLimit(undefined, "ghostcli", { kind: "quota", until: NOW + 600_000, estimated: false }, NOW);
  assert.equal(pickLimitFallback(task(), rooms(), m, NOW, { ...FAILOVER_DEFAULTS, enabled: false }).action, "stay");
  assert.equal(limitSwitchLine("GhostCLI", "OpenCode Go", NOW + 600_000), "GhostCLI hit its limit, switched to OpenCode Go (back at 12:10 UTC)");
  assert.equal(limitSwitchLine("A", "B", undefined, "session"), "A hit its session limit, switched to B");
});
