import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HealthReadings } from "./health-reading.js";
import { readHealth, type HealthReading } from "./pc-health.js";
import { LastReading } from "./single-flight.js";

const reading = (at: string, bytes: number): HealthReading => ({ at, platform: "linux", drives: [], kesher: [{ name: "models", path: "/m", bytes }], windowsOld: false, restartPending: false, startup: [], ram: { usedBytes: 1, totalBytes: 2 }, gpus: [], uptimeHours: 1 });
const tick = () => new Promise<void>((r) => setImmediate(r));

test("the health page is answered at once: quick the first time, then the last reading while a slow one runs", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-health-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let release: () => void = () => undefined;
  let now = Date.parse("2026-12-28T10:00:00Z");
  let walks = 0;
  const read = async (walking: boolean) => {
    if (!walking) return { ...reading(new Date(now).toISOString(), 0), kesher: [] };
    walks++;
    await new Promise<void>((r) => (release = r));
    return reading(new Date(now).toISOString(), walks);
  };
  const guard = () => ({ system: { ramUsed: 5, ramTotal: 10, cpu: 40 }, cards: [] });
  const readings = new HealthReadings(dir, read, guard, () => undefined, () => now);
  const first = await readings.page(false);
  assert.deepEqual([first.measuring, first.refreshing, first.reading.kesher.length], [true, true, 0]);
  release();
  await readings.fresh();
  const second = await readings.page(false);
  assert.deepEqual([second.measuring, second.refreshing, second.reading.kesher[0]!.bytes], [false, false, 1]);
  assert.equal(second.reading.ram.usedBytes, 5, "memory is the guard's current number");
  now += 120_000;
  const stale = await readings.page(false);
  assert.deepEqual([stale.refreshing, stale.reading.kesher[0]!.bytes], [true, 1], "the old reading, not the wait");
  release();
  await tick();
  await readings.fresh().catch(() => undefined);
  assert.ok(JSON.parse(await readFile(join(dir, "health-reading.json"), "utf8")).at);
  // After a restart the saved reading is the first answer.
  const again = await new HealthReadings(dir, async () => new Promise<HealthReading>(() => undefined), guard, () => undefined, () => now + 120_000).page(false);
  assert.deepEqual([again.measuring, again.refreshing, again.reading.kesher.length], [false, true, 1]);
});

test("a quick reading walks no folder", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-health-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let asked = 0;
  const r = await readHealth({ dataRoot: dir, walks: false, sizes: async () => (asked++, undefined) });
  assert.deepEqual([asked, r.kesher.length, r.temp?.bytes, r.temp?.partial], [0, 0, 0, true]);
});

test("a failed background read keeps what is kept", async () => {
  let fail = false;
  let now = 0;
  const last = new LastReading(async () => {
    if (fail) throw new Error("no");
    return 1;
  }, 10, () => now);
  assert.equal(await last.get(), 1);
  fail = true;
  now = 100;
  assert.equal(await last.get(), 1);
  await tick();
  assert.equal(await last.get(), 1);
});
