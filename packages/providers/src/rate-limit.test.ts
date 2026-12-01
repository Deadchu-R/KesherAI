import { test } from "node:test";
import assert from "node:assert/strict";
import { KeyedSerializer, isRateLimitError, limitBackoffMs } from "./rate-limit.js";

test("rate limit: concurrency, rate limit, 429 and too many requests are limits; other errors are not", () => {
  assert.equal(isRateLimitError("Z.AI error: Your current concurrent conversation limit has been reached"), true);
  assert.equal(isRateLimitError("POST https://x/v1/chat → 429 Too Many Requests"), true);
  assert.equal(isRateLimitError("Rate limit exceeded, try again later"), true);
  assert.equal(isRateLimitError("rate_limit_error"), true);
  assert.equal(isRateLimitError("Model not found"), false);
  assert.equal(isRateLimitError("connection reset (port 14290)"), false);
  assert.equal(isRateLimitError(undefined), false);
  assert.equal(isRateLimitError(""), false);
});

test("rate limit: the wait is 30-90 s and grows with the attempt", () => {
  assert.equal(limitBackoffMs(1, () => 0), 30_000);
  assert.equal(limitBackoffMs(2, () => 0), 50_000);
  assert.equal(limitBackoffMs(9, () => 0.99), 90_000);
  for (let a = 1; a < 12; a++) {
    const ms = limitBackoffMs(a);
    assert.ok(ms >= 30_000 && ms <= 90_000, String(ms));
  }
});

test("serializer: one at a time per key, in order; other keys run beside it; an error or an abort frees the line", async () => {
  const s = new KeyedSerializer();
  const log: string[] = [];
  let inFlight = 0;
  let max = 0;
  const job = (name: string, ms: number, fail = false) =>
    s.run("gc", async () => {
      inFlight++;
      max = Math.max(max, inFlight);
      log.push(`start ${name}`);
      await new Promise((r) => setTimeout(r, ms));
      inFlight--;
      log.push(`end ${name}`);
      if (fail) throw new Error("x");
    });
  const other = s.run("other", async () => log.push("other"));
  const all = await Promise.allSettled([job("a", 20), job("b", 5, true), job("c", 1)]);
  await other;
  assert.equal(max, 1);
  assert.deepEqual(log.filter((l) => l !== "other"), ["start a", "end a", "start b", "end b", "start c", "end c"]);
  assert.deepEqual(all.map((r) => r.status), ["fulfilled", "rejected", "fulfilled"]);
  // An aborted waiter leaves the line without blocking the next one.
  const hold = await s.acquire("gc");
  const ctl = new AbortController();
  const waiting = s.acquire("gc", ctl.signal);
  const after = s.run("gc", async () => "after");
  ctl.abort();
  await assert.rejects(waiting);
  hold();
  assert.equal(await after, "after");
});
