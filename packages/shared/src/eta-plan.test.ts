import test from "node:test";
import assert from "node:assert/strict";
import { parseDeadline, planDeadline, type PlanItem } from "./eta-plan.js";

const H = 3_600_000;
const now = new Date(2026, 11, 23, 18, 0).getTime();
const items = (n: number, provider = "ghostcli", minutes = 60, minutes90 = 90): PlanItem[] => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, provider, minutes, minutes90 }));
const en = (p: ReturnType<typeof planDeadline>) => p.summary.map((t) => t.en).join("\n");

test("takes the fewest agents that fit the 90% figures", () => {
  const p = planDeadline({ items: items(4), now, deadline: now + 3 * H });
  assert.equal(p.verdict, "met");
  assert.equal(p.agents, 2);
  assert.equal(p.finishAt, now + 2 * H);
  assert.equal(p.finishAt90, now + 3 * H);
  assert.equal(p.quota, undefined);
});

test("says risk when only the likely figures fit", () => {
  const p = planDeadline({ items: items(3), now, deadline: now + 1.2 * H });
  assert.equal(p.verdict, "risk");
  assert.equal(p.agents, 3);
});

test("cannot be met: best finish, what fits and the longest item floor", () => {
  const p = planDeadline({ items: [{ id: "big", provider: "ghostcli", minutes: 300 }, ...items(2)], now, deadline: now + 2 * H });
  assert.equal(p.verdict, "missed");
  assert.equal(p.finishAt, now + 5 * H);
  assert.deepEqual(p.fitIds, ["t0", "t1"]);
  assert.deepEqual(p.leftIds, ["big"]);
  assert.match(en(p), /cannot be met/);
  assert.match(en(p), /longest item \(big/);
});

test("without a measured cost no share is suggested", () => {
  const quota = { at: now, fiveHour: { usedPercentage: 30, resetsAt: now + 2 * H }, sevenDay: { usedPercentage: 40, resetsAt: now + 80 * H } };
  const p = planDeadline({ items: items(2, "claude"), now, deadline: now + 6 * H, quota });
  assert.equal(p.quota?.fiveHour?.usableNowPct, 50);
  assert.equal(p.quota?.fiveHour?.suggestedPct, undefined);
  assert.match(en(p), /Still measuring/);
  assert.match(en(planDeadline({ items: items(1, "claude"), now, deadline: now + 6 * H })), /no current quota reading/);
});

test("a measured cost gives a share and waits for the reset when the window is short", () => {
  const quota = { at: now, fiveHour: { usedPercentage: 70, resetsAt: now + 3 * H }, sevenDay: { usedPercentage: 40, resetsAt: now + 80 * H } };
  const claudeCost = { fiveHourPctPerAgentHour: 10, weekPctPerAgentHour: 1 };
  const p = planDeadline({ items: items(2, "claude", 60, 60), now, deadline: now + 2.5 * H, quota, claudeCost });
  assert.equal(p.verdict, "missed");
  assert.equal(p.finishAt, now + 4 * H);
  assert.equal(p.quota?.fiveHour?.needPct, 20);
  assert.equal(p.quota?.fiveHour?.suggestedPct, 10);
  assert.equal(p.quota?.week?.suggestedPct, 2);
  assert.deepEqual(p.fitIds, ["t0"]);
});

test("a full window holds Claude until it resets", () => {
  const quota = { at: now, fiveHour: { usedPercentage: 90, resetsAt: now + H } };
  const p = planDeadline({ items: items(1, "claude", 30, 30), now, deadline: now + 3 * H, quota });
  assert.equal(p.verdict, "met");
  assert.equal(p.finishAt, now + 1.5 * H);
});

test("reads Hebrew and English deadline phrases", () => {
  const at = (s: string) => parseDeadline(s, now)?.at;
  const d = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime();
  assert.equal(at("עד מחר בבוקר"), d(24, 8));
  assert.equal(at("by tomorrow 9:00"), d(24, 9));
  assert.equal(at("by tomorrow morning"), d(24, 8));
  assert.equal(at("עד מחר ב-9"), d(24, 9));
  assert.equal(at("עד היום ב-9 בערב"), d(23, 21));
  assert.equal(at("tonight"), d(23, 23, 59));
  assert.equal(at("by 17:00"), d(24, 17));
  assert.equal(at("תוך שעתיים"), now + 2 * H);
  assert.equal(at("in 3 hours"), now + 3 * H);
  assert.equal(at("עד יום ראשון"), d(27, 23, 59));
  assert.equal(at("24.12 at 10:00"), d(24, 10));
  assert.equal(at("finish the design category"), undefined);
  assert.equal(at("use 3 agents"), undefined);
  assert.ok(parseDeadline("by tomorrow", now)?.assumption);
});

test("12 at night is midnight, and a small hour said for tonight is tomorrow's", () => {
  const now = new Date(2026, 11, 23, 14, 0).getTime();
  const at = (s: string) => parseDeadline(s, now)?.at;
  const midnight = new Date(2026, 11, 24, 0, 0).getTime();
  assert.equal(at("עד 12 בלילה"), midnight);
  assert.equal(at("by 12 at night"), midnight);
  assert.equal(at("tonight at 12"), midnight);
  assert.equal(at("עד הלילה ב-2"), new Date(2026, 11, 24, 2, 0).getTime());
  assert.equal(at("tonight at 1"), new Date(2026, 11, 24, 1, 0).getTime());
  assert.equal(at("tonight at 11"), new Date(2026, 11, 23, 23, 0).getTime());
  assert.equal(at("עד 2 בלילה"), new Date(2026, 11, 24, 2, 0).getTime());
});
