import assert from "node:assert/strict";
import { test } from "node:test";
import { HIDDEN_POLL_MS, keepIfSame, nextPollDelay, pollDelay, startPolling } from "./poll.js";

/** Polls until `cond` holds (up to 5 s) instead of sleeping a fixed time. */
const until = async (cond: () => boolean) => {
  for (let i = 0; i < 500 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
};

test("a paused poll waits for the tab to show; a slow one keeps polling", () => {
  assert.equal(nextPollDelay(4000, false, "pause"), 4000);
  assert.equal(nextPollDelay(4000, true, "pause"), undefined);
  assert.equal(nextPollDelay(4000, true, "slow"), HIDDEN_POLL_MS);
  assert.equal(nextPollDelay(4000, true), HIDDEN_POLL_MS);
});

test("pairing and guard keep polling while hidden, at their own slower pace", () => {
  assert.equal(nextPollDelay(3000, true, "slow", 15_000), 15_000);
  assert.equal(nextPollDelay(3000, false, "slow", 15_000), 3000);
  assert.equal(nextPollDelay(20_000, true, "slow", 15_000), 20_000);
});

test("startPolling calls at once, never twice at the same time, and stops", async () => {
  let calls = 0;
  let open = 0;
  let most = 0;
  const stop = startPolling(async () => {
    calls++;
    open++;
    most = Math.max(most, open);
    await new Promise((r) => setTimeout(r, 15));
    open--;
  }, 5);
  await until(() => calls >= 2);
  stop();
  const seen = calls;
  // flake-scan-ok: absence, nothing to poll for
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(seen >= 2, `polled ${seen} times`);
  assert.equal(most, 1);
  assert.equal(calls, seen);
});

test("skipFirst waits one round before the first call, like setInterval did", async () => {
  let calls = 0;
  const stop = startPolling(() => void calls++, 30, { whenHidden: "pause", skipFirst: true });
  assert.equal(calls, 0);
  // flake-scan-ok: absence, nothing to poll for
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls, 0);
  await until(() => calls >= 1);
  stop();
  assert.ok(calls >= 1, `polled ${calls} times`);
});

test("a visible tab keeps its pace, a hidden one polls every 10 s at most", () => {
  assert.equal(pollDelay(3000, false), 3000);
  assert.equal(pollDelay(3000, true), HIDDEN_POLL_MS);
  assert.equal(pollDelay(15_000, true), 15_000);
});

test("keepIfSame keeps the old object for an equal answer, takes a changed one", () => {
  const old = { tasks: [{ id: "a", status: "open" }] };
  assert.equal(keepIfSame(old, { tasks: [{ id: "a", status: "open" }] }), old);
  const changed = { tasks: [{ id: "a", status: "done" }] };
  assert.equal(keepIfSame(old, changed), changed);
  assert.equal(keepIfSame<typeof old | undefined>(undefined, old), old);
  // With a state tag only the tag counts.
  const tagged = { rev: "r1", tasks: [1] };
  assert.equal(keepIfSame(tagged, { rev: "r1", tasks: [1] }), tagged);
  const next = { rev: "r2", tasks: [1] };
  assert.equal(keepIfSame(tagged, next), next);
});

test("backoffWait stretches the wait while the server is slow, never below twice the last poll, and caps it", async () => {
  const { backoffWait, SLOW_POLL_CAP_MS } = await import("./poll");
  assert.equal(backoffWait(3000, 100, "ok"), 3000);
  assert.equal(backoffWait(3000, 100, "slow"), 9000);
  assert.equal(backoffWait(3000, 100, "timeout"), 15000);
  assert.equal(backoffWait(3000, 5000, "ok"), 10000);
  assert.equal(backoffWait(3000, 60_000, "offline"), SLOW_POLL_CAP_MS);
  assert.equal(backoffWait(120_000, 100, "slow"), 120_000);
});
