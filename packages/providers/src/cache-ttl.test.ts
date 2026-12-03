import assert from "node:assert/strict";
import test from "node:test";
import { CacheTtl } from "./cache-ttl.js";

test("first call on a cold prefix asks for the free preflight in 5m mode", () => {
  const ttl = new CacheTtl();
  assert.deepEqual(ttl.decide("main", 0), { action: "preflight", mode: "5m" });
});

test("a fresh cache needs nothing; after 4 minutes it is kept alive; after 5 minutes it expired", () => {
  const ttl = new CacheTtl();
  ttl.touch("main", 0);
  assert.deepEqual(ttl.decide("main", 60_000), { action: "none", mode: "5m" });
  // 4 minutes after the touch: inside the keep-alive window (the max_tokens:0 pre-warm).
  assert.deepEqual(ttl.decide("main", 4 * 60_000), { action: "keep-alive", mode: "5m" });
  // The pre-warm refreshed it, so the next minute is fresh again.
  ttl.touch("main", 4 * 60_000, "keep-alive");
  assert.deepEqual(ttl.decide("main", 4 * 60_000 + 60_000), { action: "none", mode: "5m" });
  // Five minutes after the first touch the pre-warm still holds the cache (it lives 5 minutes from minute 4).
  assert.deepEqual(ttl.decide("main", 5 * 60_000 + 1), { action: "none", mode: "5m" });
  // Past the 5-minute TTL counted from the last touch (minute 4): expired, back to a cold preflight.
  assert.deepEqual(ttl.decide("main", 4 * 60_000 + 5 * 60_000 + 1), { action: "preflight", mode: "5m" });
});

test("two keep-alives within 15 minutes switch the breakpoints to the 1h TTL automatically", () => {
  const ttl = new CacheTtl();
  ttl.touch("main", 0);
  assert.deepEqual(ttl.decide("main", 4 * 60_000), { action: "keep-alive", mode: "5m" });
  ttl.touch("main", 4 * 60_000, "keep-alive");
  assert.deepEqual(ttl.decide("main", 8 * 60_000), { action: "keep-alive", mode: "5m" });
  ttl.touch("main", 8 * 60_000, "keep-alive");
  // The third window: two refreshes inside 15 minutes → this call switches to ttl "1h".
  assert.deepEqual(ttl.decide("main", 12 * 60_000), { action: "switch-1h", mode: "1h" });
  // From now the window is 50 minutes: nothing to do at minute 13.
  ttl.touch("main", 12 * 60_000, "call");
  assert.deepEqual(ttl.decide("main", 13 * 60_000), { action: "none", mode: "1h" });
  // 50 minutes after the last touch: keep-alive under the 1h TTL.
  assert.deepEqual(ttl.decide("main", 12 * 60_000 + 50 * 60_000), { action: "keep-alive", mode: "1h" });
  // Past the full hour with no touch: expired, back to 5m.
  assert.deepEqual(ttl.decide("main", 12 * 60_000 + 60 * 60_000 + 1), { action: "preflight", mode: "5m" });
});

test("keys are independent: one chat's expiry does not touch another", () => {
  const ttl = new CacheTtl();
  ttl.touch("main", 0);
  ttl.touch("helper", 0);
  assert.deepEqual(ttl.decide("helper", 6 * 60_000), { action: "preflight", mode: "5m" });
  assert.deepEqual(ttl.decide("main", 60_000), { action: "none", mode: "5m" });
});
