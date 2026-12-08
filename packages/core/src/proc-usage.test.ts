import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCpuTime, parsePsLine, sumByProgram, UsageTracker } from "./proc-usage.js";

test("ps processor time: Linux and macOS forms", () => {
  assert.equal(parseCpuTime("00:00:12"), 12);
  assert.equal(parseCpuTime("1-02:03:04"), 86400 + 7200 + 180 + 4);
  assert.equal(parseCpuTime("3:25.50"), 205.5);
  assert.equal(parseCpuTime("1:02:03.25"), 3723.25);
  assert.equal(parseCpuTime("abc"), undefined);
});

test("ps line: memory in KB, time, command; a line that does not fit is skipped", () => {
  assert.deepEqual(parsePsLine("  2048 00:01:00 /usr/bin/game --fullscreen"), { ramMb: 2, cpuSec: 60, first: "/usr/bin/game", rest: " --fullscreen" });
  assert.equal(parsePsLine("garbage"), undefined);
});

test("programs are summed over their processes", () => {
  const sums = sumByProgram([{ name: "game.exe", cpuSec: 10, ramMb: 100 }, { name: "Game", cpuSec: 5, ramMb: 50 }, { name: "x" }]);
  assert.deepEqual(sums, [{ name: "game", cpuSec: 15, ramMb: 150 }]);
});

test("tracker: share of the whole processor between two reads, and for how long it stayed over the limit", () => {
  const t = new UsageTracker(4);
  const read = (sec: number, at: number, ram = 100) => t.update([{ name: "game", cpuSec: sec, ramMb: ram }], at, 50);
  assert.deepEqual(read(0, 0).map((u) => [u.cpuPct, u.cpuForS]), [[0, 0]], "first read: memory only");
  // 60 s of processor time in 30 s on 4 cores = 50 %.
  const a = read(60, 30_000)[0]!;
  assert.deepEqual([a.cpuPct, a.cpuForS], [50, 30], "at the limit counts, held since the earlier read");
  assert.equal(read(60, 30_000).length, 1, "the same read twice changes nothing");
  const b = read(120, 60_000)[0]!;
  assert.deepEqual([b.cpuPct, b.cpuForS], [50, 60]);
  const c = read(125, 90_000)[0]!;
  assert.deepEqual([Math.round(c.cpuPct * 10) / 10, c.cpuForS], [4.2, 0], "dropping under the limit restarts the count");
  assert.equal(read(10, 120_000)[0]!.cpuPct, 0, "a process that ended is no negative use");
});
