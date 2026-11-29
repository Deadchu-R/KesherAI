import { test } from "node:test";
import assert from "node:assert/strict";
import { addRelayHour, allowedRelayBands, decayRelayHours, emptyRelayHours, formatBandRanges, nextAllowedBand, relayHourVerdict, relayHoursFromLog, type RelayRun } from "./task-inbox.js";

const b = (probes: number, probesOk: number, runs: number, ok: number) => ({ probes, probesOk, runs, ok });

test("hour verdict: weak, good and unknown follow the runs first, then the probes", () => {
  assert.equal(relayHourVerdict(b(0, 0, 5, 0)), "weak"); // 3+ runs, share 0
  assert.equal(relayHourVerdict(b(0, 0, 3, 0)), "weak");
  assert.equal(relayHourVerdict(b(8, 2, 0, 0)), "weak"); // fewer than 3 runs: 8+ probes, 0.25
  assert.equal(relayHourVerdict(b(5, 0, 0, 0)), "unknown"); // 5 probes are not yet enough to call it weak
  assert.equal(relayHourVerdict(b(8, 2, 2, 2)), "weak"); // 2 runs do not count: the probes decide
  assert.equal(relayHourVerdict(b(0, 0, 4, 2)), "good"); // 0.5
  assert.equal(relayHourVerdict(b(3, 3, 0, 0)), "good");
  assert.equal(relayHourVerdict(b(0, 0, 10, 4)), "unknown"); // 0.4: neither
  assert.equal(relayHourVerdict(b(2, 0, 2, 0)), "unknown"); // not enough tries
  assert.equal(relayHourVerdict(b(0, 0, 10, 3)), "unknown"); // exactly 0.3 is not weak
});

test("decay multiplies every count by 0.97 per day and keeps the shape", () => {
  const bands = addRelayHour(emptyRelayHours(), Date.UTC(2024, 0, 1, 10), -120, { probe: false, ok: true });
  assert.equal(bands[4]!.runs, 1);
  const d = decayRelayHours(bands);
  assert.ok(Math.abs(d[4]!.runs - 0.97) < 1e-9 && Math.abs(d[4]!.ok - 0.97) < 1e-9);
  assert.ok(Math.abs(decayRelayHours(bands, 2)[4]!.runs - 0.97 ** 2) < 1e-9);
  assert.equal(d.length, 8);
});

test("migration from the relay log gives the same bands as the report", () => {
  const at = Date.UTC(2024, 0, 1, 10);
  const log: RelayRun[] = [{ at, id: "probe", model: "m", status: "probe-ok", ms: 1 }, { at, id: "a", model: "m", status: "done", ms: 1 }, { at, id: "b", model: "m", status: "rate-limited", ms: 1 }];
  const bands = relayHoursFromLog(log, -120);
  assert.deepEqual([bands[4]!.probes, bands[4]!.probesOk, bands[4]!.runs, bands[4]!.ok], [1, 1, 2, 1]);
});

test("allowed bands: learned (everything not weak), manual wins, all weak falls back to all", () => {
  const bands = emptyRelayHours();
  bands[1] = { band: 1, probes: 0, probesOk: 0, runs: 5, ok: 0 };
  const learned = allowedRelayBands(bands);
  assert.deepEqual([learned.source, learned.allowed[1], learned.allowed.filter(Boolean).length], ["learned", false, 7]);
  assert.equal(allowedRelayBands(emptyRelayHours()).source, "all");
  const manual = allowedRelayBands(bands, [1, 6, 6, 9]);
  assert.deepEqual([manual.source, manual.allowed.map(Number).join("")], ["manual", "01000010"]);
  const allWeak = bands.map((x) => ({ ...x, runs: 5, ok: 0 }));
  assert.deepEqual([allowedRelayBands(allWeak).source, allowedRelayBands(allWeak).allowed.every(Boolean)], ["all", true]);
});

test("next allowed band: the start of the next allowed 3-hour band in the PC's timezone", () => {
  const allowed = [true, true, true, true, false, false, true, true]; // 12-18 not allowed
  const at = Date.UTC(2024, 0, 1, 10, 30); // 12:30 local (UTC+2): band 4
  const n = nextAllowedBand(allowed, at, -120)!;
  assert.equal(n.band, 6);
  assert.equal(n.start, Date.UTC(2024, 0, 1, 16, 0)); // 18:00 local
  assert.equal(nextAllowedBand(allowed, Date.UTC(2024, 0, 1, 7, 0), -120), undefined); // 09:00 is allowed
  assert.equal(nextAllowedBand(allowed.map(() => false), at, -120), undefined);
  assert.equal(nextAllowedBand([true, false, false, false, false, false, false, false], at, -120)!.start, Date.UTC(2024, 0, 1, 22, 0)); // the next local midnight
});

test("band ranges join neighbours", () => {
  assert.equal(formatBandRanges([false, false, false, false, true, true, false, true]), "12–18, 21–24");
  assert.equal(formatBandRanges([true, false, false, false, false, false, false, false]), "00–03");
  assert.equal(formatBandRanges(Array(8).fill(false)), "");
});
