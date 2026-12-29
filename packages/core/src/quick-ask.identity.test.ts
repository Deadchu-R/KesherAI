/**
 * Identity cases for the Rust port of quick-ask.ts (apps/kesherd/crates/kesher-tools/tests/quick_ask.rs). The PC's zone
 * is fixed to one without a clock change in December; the Rust side uses its offset (+120 minutes). Made-up data only.
 * Write the fixture with KESHER_GOLDEN_WRITE=1.
 */
process.env.TZ = "Asia/Jerusalem";

import assert from "node:assert/strict";
import test from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { QUICK_ASK_LIMITS, QUICK_LARGE_MAX_MS, QUICK_SMALL_MAX_BYTES, changeQuickLarge, hhmm, quickLargeEnd } from "./quick-ask.js";

const NOW = new Date(2026, 11, 14, 10, 30, 0).getTime();
const NOWS = [NOW, new Date(2026, 11, 14, 0, 0, 0).getTime(), new Date(2026, 11, 14, 23, 59, 0).getTime(), new Date(2026, 11, 14, 18, 0, 0).getTime()];

async function buildCases(): Promise<unknown[]> {
  const cases: unknown[] = [];
  cases.push({ fn: "QUICK_ASK_LIMITS", out: QUICK_ASK_LIMITS });
  cases.push({ fn: "QUICK_LARGE_MAX_MS", out: QUICK_LARGE_MAX_MS });
  cases.push({ fn: "QUICK_SMALL_MAX_BYTES", out: QUICK_SMALL_MAX_BYTES });
  for (const ms of [0, 1, 59_999, 60_000, NOW, NOW + 1, -3_600_000, 1_800_000_000_000, 86_399_999]) cases.push({ fn: "hhmm", in: { ms }, out: hhmm(ms) });
  const ends: { until?: string; hours?: number }[] = [
    { until: "18:00" }, { until: "10:30" }, { until: "10:29" }, { until: "2:30" }, { until: "02:30" }, { until: " 18:00 " }, { until: "22:30" },
    { until: "22:31" }, { until: "14:00" }, { until: "00:00" }, { until: "23:59" }, { until: "24:00" }, { until: "12:60" }, { until: "7:5" },
    { until: "123:00" }, { until: "ab:cd" }, { until: "" }, { until: "שמונה" }, { until: "18:00 שעה" }, { until: "١٠:٣٠" }, { until: "1:2:3" }, { until: "18:00\n" },
    { hours: 3 }, { hours: 12 }, { hours: 12.0001 }, { hours: 13 }, { hours: 0 }, { hours: -1 }, { hours: 0.5 }, { hours: 1.0000005 }, { hours: 2.5, until: "99:99" }, {},
  ];
  for (const now of NOWS) for (const o of ends) cases.push({ fn: "quickLargeEnd", in: { nowMs: now, ...o }, out: quickLargeEnd(new Date(now), o) });
  type Step = { action: string; until?: string; hours?: number };
  const settingsList: (number | undefined)[] = [undefined, NOW + 3_600_000, NOW - 1, NOW, NOW + 11 * 3_600_000];
  const steps: Step[] = [
    { action: "status" }, { action: "off" }, { action: "on" }, { action: "on", hours: 2 }, { action: "on", until: "23:00" }, { action: "on", until: "9:15" },
    { action: "on", until: "בוקר" }, { action: "on", hours: 20 }, { action: "bogus" }, { action: "" }, { action: "ON", hours: 1 },
  ];
  const realNow = Date.now;
  try {
    for (const largeUntil of settingsList) {
      for (const s of steps) {
        const settings: { largeUntil?: number | undefined } = largeUntil === undefined ? {} : { largeUntil };
        let saves = 0;
        Date.now = () => NOW;
        const end = { ...(s.until !== undefined && { until: s.until }), ...(s.hours !== undefined && { hours: s.hours }) };
        const out = await changeQuickLarge(settings, async () => { saves++; }, s.action as "status", end);
        cases.push({ fn: "changeQuickLarge", in: { nowMs: NOW, ...(largeUntil !== undefined && { largeUntil }), ...s }, out: { ...out, largeUntil: settings.largeUntil ?? null, saves } });
      }
    }
  } finally {
    Date.now = realNow;
  }
  return cases;
}

test("quick-ask identity fixture", async () => {
  const cases = await buildCases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("quick_ask", cases);
  const golden = readGolden("quick_ask");
  assert.equal(golden.length, cases.length);
  golden.forEach((g, i) => assert.equal(JSON.stringify(g), JSON.stringify(cases[i])));
});
