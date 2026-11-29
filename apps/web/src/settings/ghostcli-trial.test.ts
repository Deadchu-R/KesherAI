import { test } from "node:test";
import assert from "node:assert/strict";
import type { RelayHourBand, RelayReport, RelayRun } from "@kesher/shared";
import { agoParts, hasTrialData, hourBandBestWorst, hourBandCell, hourBandLabel, hourBandLine, hourBandLineParts, showHourBands, trialVerdict } from "./ghostcli-trial.js";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const run = (status: RelayRun["status"], minsAgo: number): RelayRun => ({ at: NOW - minsAgo * MIN, id: "t", model: "m", status, ms: MIN });
const report = (over: Partial<RelayReport>): RelayReport => ({ probes: 0, probesOk: 0, runs: 0, done: 0, partial: 0, failed: 0, handedOff: 0, rateLimited: 0, recent: [], byHour: [], ...over });
const health = (ok: boolean, minsAgo: number) => ({ at: NOW - minsAgo * MIN, ok, ms: 900, model: "m", note: "" });

test("a fresh answered check is working, counted from the check", () => {
  assert.deepEqual(trialVerdict(report({ health: health(true, 4), probes: 1, probesOk: 1 }), NOW), { kind: "working", minutesAgo: 4 });
});

test("a finished run newer than the check counts as the last answer", () => {
  const r = report({ health: health(true, 30), recent: [run("done", 2)], runs: 1 });
  assert.deepEqual(trialVerdict(r, NOW), { kind: "working", minutesAgo: 2 });
});

test("a failed check after the last answer is down, with the time of the check", () => {
  const r = report({ health: health(false, 10), recent: [run("done", 120)], runs: 1 });
  assert.deepEqual(trialVerdict(r, NOW), { kind: "down", at: NOW - 10 * MIN });
});

test("a run that finished after a failed check means it answers again", () => {
  const r = report({ health: health(false, 10), recent: [run("partial", 3)], runs: 1 });
  assert.deepEqual(trialVerdict(r, NOW), { kind: "working", minutesAgo: 3 });
});

test("the newest run ending in too many requests is limited", () => {
  const r = report({ health: health(true, 20), recent: [run("rate-limited", 5), run("done", 40)], runs: 2 });
  assert.deepEqual(trialVerdict(r, NOW), { kind: "limited", at: NOW - 5 * MIN });
});

test("runs that only failed, with no answer at all, are down", () => {
  assert.deepEqual(trialVerdict(report({ recent: [run("failed", 7)], runs: 1 }), NOW), { kind: "down", at: NOW - 7 * MIN });
});

test("a handed-off run alone is not a verdict", () => {
  assert.deepEqual(trialVerdict(report({ recent: [run("handed-off", 7)], runs: 1 }), NOW), { kind: "unknown" });
});

test("a clock that is behind never gives negative minutes", () => {
  assert.deepEqual(trialVerdict(report({ health: health(true, -5) }), NOW), { kind: "working", minutesAgo: 0 });
});

test("hasTrialData is false only for an empty or missing report", () => {
  assert.equal(hasTrialData(undefined), false);
  assert.equal(hasTrialData(report({})), false);
  assert.equal(hasTrialData(report({ runs: 1 })), true);
  assert.equal(hasTrialData(report({ health: health(true, 1) })), true);
});

test("agoParts picks the unit", () => {
  assert.deepEqual(agoParts(0), { unit: "now", n: 0 });
  assert.deepEqual(agoParts(4), { unit: "min", n: 4 });
  assert.deepEqual(agoParts(60), { unit: "hour", n: 1 });
  assert.deepEqual(agoParts(1500), { unit: "day", n: 1 });
});

const band = (i: number, over: Partial<RelayHourBand>): RelayHourBand => ({ band: i, probes: 0, probesOk: 0, runs: 0, ok: 0, ...over });
const hours = (over: Partial<Record<number, Partial<RelayHourBand>>>): RelayHourBand[] => Array.from({ length: 8 }, (_, i) => band(i, over[i] ?? {}));
const Lhe = (he: string, _en: string) => he;
const Len = (_he: string, en: string) => en;

test("hourBandLabel names each 3-hour band", () => {
  assert.equal(hourBandLabel(0), "00–03");
  assert.equal(hourBandLabel(3), "09–12");
  assert.equal(hourBandLabel(7), "21–24");
});

test("hourBandCell colours by the success share and counts whichever source it used", () => {
  assert.deepEqual(hourBandCell(band(1, {})), { label: "03–06", color: "hsl(0 0% 32%)", count: "" });
  const runs = hourBandCell(band(6, { runs: 9, ok: 7 }));
  assert.equal(runs.label, "18–21");
  assert.equal(runs.count, "7/9");
  assert.match(runs.color, /^hsl\((\d+) 70% 45%\)$/);
  const hue = Number(runs.color.match(/^hsl\((\d+)/)![1]);
  assert.ok(hue > 0 && hue < 120, "red→green, not beyond either end");
  assert.equal(hourBandCell(band(6, { runs: 9, ok: 0 })).color, "hsl(0 70% 45%)");
  assert.equal(hourBandCell(band(6, { runs: 9, ok: 9 })).color, "hsl(120 70% 45%)");
  assert.equal(hourBandCell(band(2, { probes: 5, probesOk: 0 })).count, "0/5");
  assert.equal(hourBandCell(band(2, { probes: 5, probesOk: 0 })).color, "hsl(0 70% 45%)");
});

test("showHourBands waits for 10 tries in all", () => {
  assert.equal(showHourBands(hours({ 0: { runs: 4, ok: 2 }, 1: { probes: 5, probesOk: 5 } })), false);
  assert.equal(showHourBands(hours({ 0: { runs: 4, ok: 2 }, 1: { probes: 6, probesOk: 5 } })), true);
});

test("hourBandBestWorst needs two bands with at least 3 tries and ranks by share", () => {
  assert.equal(hourBandBestWorst(hours({ 0: { runs: 5, ok: 5 } })), null);
  const picks = hourBandBestWorst(hours({
    0: { probes: 4, probesOk: 0 },
    3: { runs: 4, ok: 3 },
    6: { runs: 9, ok: 7 },
    7: { probes: 2, probesOk: 2 },
  }));
  assert.deepEqual(picks, { best: { band: 6, count: "7/9" }, worst: { band: 0, count: "0/4" } });
  // same share: the band with more tries wins, then the lower band.
  const tie = hourBandBestWorst(hours({ 2: { runs: 3, ok: 2 }, 5: { runs: 6, ok: 4 } }));
  assert.deepEqual(tie, { best: { band: 5, count: "4/6" }, worst: { band: 2, count: "2/3" } });
});

test("the best/worst line reads in both languages and its parts keep the hour ranges", () => {
  const src = hours({ 3: { probes: 5, probesOk: 0 }, 6: { runs: 9, ok: 7 } });
  assert.equal(hourBandLine(src, Lhe), "הכי טוב: 18–21 (7/9) · הכי חלש: 09–12 (0/5)");
  assert.equal(hourBandLine(src, Len), "Best: 18–21 (7/9) · Worst: 09–12 (0/5)");
  const parts = hourBandLineParts(src, Len).map((p) => p.text ?? p.label).join("");
  assert.equal(parts, hourBandLine(src, Len));
  assert.ok(hourBandLineParts(src, Len).some((p) => p.band === 6 && p.label === "18–21"), "the range stays a piece for the <bdi>");
  assert.deepEqual(hourBandLine(hours({ 0: { runs: 3, ok: 3 } }), Lhe), "");
});
