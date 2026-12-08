import { test } from "node:test";
import assert from "node:assert/strict";
import { BURN_LIMITS, BurnTracker, burnOf } from "./provider-burn.js";
import { cleanProviderQuotas, type ProviderQuota } from "./provider-quotas.js";

const T0 = Date.UTC(2026, 11, 8, 10, 0, 0);
const MIN = 60_000;

/** One row with one bar at the given share left. */
const row = (left: number, resetAt?: number): ProviderQuota => ({ id: "opencode", kind: "opencode", group: "tasks", name: "OpenCode", state: "ok", bars: [{ label: "day", left, ...(resetAt ? { resetAt } : {}) }] });

test("burnOf needs history, a real drop and enough time", () => {
  assert.equal(burnOf([], 0.5, T0), undefined);
  assert.equal(burnOf([{ at: T0 - 5 * MIN, left: 0.6 }], 0.5, T0), undefined, "5 minutes is too short");
  assert.equal(burnOf([{ at: T0 - 60 * MIN, left: 0.505 }], 0.5, T0), undefined, "half a percent is rounding");
  assert.equal(burnOf([{ at: T0 - 60 * MIN, left: 0.4 }], 0.5, T0), undefined, "a rise is not use");
  assert.equal(burnOf([{ at: T0 - 60 * MIN, left: 0.6 }], 0, T0), undefined, "already empty");
});

test("burnOf: 10% per hour with 50% left runs out in 5 hours", () => {
  const r = burnOf([{ at: T0 - 60 * MIN, left: 0.6 }], 0.5, T0);
  assert.equal(r?.pace, 0.1);
  assert.equal(r?.outAt, T0 + 5 * 60 * MIN);
});

test("burnOf: a pace that runs out beyond a week is not reported", () => {
  assert.equal(burnOf([{ at: T0 - 170 * MIN, left: 0.8101 }], 0.8, T0), undefined);
});

test("the tracker adds pace and outAt after a second reading, never changes its input", () => {
  const t = new BurnTracker();
  const first = row(0.6);
  assert.equal(t.annotate([first], T0)[0]!.bars[0]!.outAt, undefined);
  const out = t.annotate([row(0.5)], T0 + 60 * MIN)[0]!.bars[0]!;
  assert.equal(out.pace, 0.1);
  assert.equal(out.outAt, T0 + 6 * 60 * MIN);
  assert.equal(first.bars[0]!.pace, undefined);
});

test("a refill (the share goes up) forgets the older readings", () => {
  const t = new BurnTracker();
  t.annotate([row(0.2)], T0);
  t.annotate([row(1)], T0 + 60 * MIN);
  const out = t.annotate([row(0.9)], T0 + 120 * MIN)[0]!.bars[0]!;
  assert.equal(out.pace, 0.1, "only the readings after the refill count");
});

test("readings closer than the gap are not kept twice, and old ones age out", () => {
  const t = new BurnTracker();
  t.annotate([row(0.6)], T0);
  t.annotate([row(0.59)], T0 + MIN);
  const out = t.annotate([row(0.5)], T0 + 60 * MIN)[0]!.bars[0]!;
  assert.equal(out.pace, 0.1, "the reading of minute 1 was skipped, so the first one counts");
  const later = t.annotate([row(0.5)], T0 + 60 * MIN + BURN_LIMITS.windowMs + MIN)[0]!.bars[0]!;
  assert.equal(later.outAt, undefined);
});

test("bars without a share are left as they are, and the tracker stays bounded", () => {
  const t = new BurnTracker();
  const bare: ProviderQuota = { ...row(0.5), bars: [{ label: "day", used: 3 }] };
  assert.deepEqual(t.annotate([bare], T0)[0]!.bars, [{ label: "day", used: 3 }]);
  for (let i = 0; i < BURN_LIMITS.bars + 20; i++) t.annotate([{ ...row(0.5), id: `p${i}` }], T0);
  assert.ok((t as unknown as { seen: Map<string, unknown> }).seen.size <= BURN_LIMITS.bars);
});

test("the strict reader keeps a clean pace and outAt and drops nonsense", () => {
  const ok = cleanProviderQuotas([{ ...row(0.5), bars: [{ label: "day", left: 0.5, pace: 0.1, outAt: T0 }] }])[0]!.bars[0]!;
  assert.equal(ok.pace, 0.1);
  assert.equal(ok.outAt, T0);
  const bad = cleanProviderQuotas([{ ...row(0.5), bars: [{ label: "day", left: 0.5, pace: -1, outAt: "soon" }] }])[0]!.bars[0]!;
  assert.equal(bad.pace, undefined);
  assert.equal(bad.outAt, undefined);
});
