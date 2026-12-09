import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MeasureJob, compareRuns, loadMeasures, parseGpuEncode, readGpuEncodePct, runMeasure, saveMeasure, type MeasureResult, type PathNumbers } from "./capture-measure.js";
import { waitFor } from "./test-util.js";

/** A clock that only moves when the fake sleep or a step moves it. */
function clock() {
  let t = 1_000_000;
  return { now: () => t, sleep: async (ms: number) => void (t += Math.max(1, ms)), advance: (ms: number) => void (t += ms) };
}
const nums = (o: Partial<PathNumbers> = {}): PathNumbers => ({ frames: 100, fps: 30, p50Ms: 40, p95Ms: 60, kbps: 4000, cpuPct: 20, ...o });

test("runMeasure: native then JPEG, each for the seconds asked, with the live meter's numbers and a verdict", async () => {
  const c = clock();
  const phases: string[] = [];
  const r = await runMeasure({
    seconds: 2,
    platform: "win32",
    nativeStep: () => { c.advance(10); return 5000; }, // 10 ms and 5000 bytes per picture
    info: { capture: "Dxgi", encoder: "MediaFoundation (X)" },
    jpegStep: async () => { c.advance(80); return 60_000; },
    gpuEncodePct: async () => 7.5,
    onPhase: (p) => phases.push(p),
    now: c.now,
    sleep: c.sleep,
  });
  assert.deepEqual(phases, ["native", "jpeg"]);
  assert.equal(r.seconds, 2);
  assert.ok(r.native && r.native.frames > 100);
  assert.equal(r.native!.p50Ms, 10);
  assert.equal(r.jpeg.p50Ms, 80);
  assert.ok(r.native!.fps > r.jpeg.fps);
  assert.ok(r.native!.kbps < r.jpeg.kbps);
  assert.equal(r.gpuEncodePct, 7.5);
  assert.equal(r.capture, "Dxgi");
  assert.equal(r.verdict, "native-better");
  assert.deepEqual(r.notes, []);
});

test("runMeasure: a still screen (few native pictures) says so and gives no verdict; the seconds are clamped", async () => {
  const c = clock();
  let n = 0;
  const r = await runMeasure({ seconds: 999, platform: "win32", nativeStep: () => { c.advance(60); return ++n <= 2 ? 3000 : null; }, jpegStep: async () => { c.advance(100); return 50_000; }, now: c.now, sleep: c.sleep });
  assert.equal(r.seconds, 30);
  assert.equal(r.verdict, "no-data");
  assert.ok(r.notes.includes("idle-native"));
});

test("runMeasure: without native only JPEG runs, with the reason; native that keeps failing stops early", async () => {
  const c = clock();
  const jpeg = async () => { c.advance(50); return 40_000; };
  const none = await runMeasure({ seconds: 1, platform: "linux", nativeReason: "the native addon is not installed", jpegStep: jpeg, now: c.now, sleep: c.sleep });
  assert.equal(none.native, undefined);
  assert.equal(none.nativeReason, "the native addon is not installed");
  assert.equal(none.verdict, "no-native");
  assert.deepEqual(none.notes, ["no-native"]);
  const dead = await runMeasure({ seconds: 1, platform: "win32", nativeStep: () => undefined, jpegStep: jpeg, now: c.now, sleep: c.sleep });
  assert.ok(dead.notes.includes("native-stopped"));
  assert.equal(dead.native!.frames, 0);
});

test("runMeasure: JPEG that cannot capture at all fails the run; a missing GPU counter is a note", async () => {
  const c = clock();
  await assert.rejects(runMeasure({ seconds: 1, platform: "win32", jpegStep: async () => { throw new Error("no screen"); }, now: c.now, sleep: c.sleep }), /could not be captured/);
  const r = await runMeasure({ seconds: 1, platform: "win32", nativeStep: () => { c.advance(10); return 1000; }, gpuEncodePct: async () => undefined, jpegStep: async () => { c.advance(50); return 9000; }, now: c.now, sleep: c.sleep });
  assert.ok(r.notes.includes("gpu-na"));
  assert.equal(r.gpuEncodePct, undefined);
});

test("compareRuns: better, worse, similar, no native, not enough pictures (10 % tolerance, two metrics needed)", () => {
  const j = nums();
  assert.equal(compareRuns(undefined, j), "no-native");
  assert.equal(compareRuns(nums({ frames: 2 }), j), "no-data");
  assert.equal(compareRuns(nums({ p50Ms: 10, cpuPct: 5, kbps: 2000, fps: 60 }), j), "native-better");
  assert.equal(compareRuns(nums({ p50Ms: 90, cpuPct: 50 }), j), "native-worse");
  assert.equal(compareRuns(nums({ p50Ms: 41, fps: 31, cpuPct: 20.5, kbps: 4100 }), j), "similar");
  assert.equal(compareRuns(nums({ p50Ms: 10 }), j), "similar", "one better number is not enough");
});

test("parseGpuEncode: this process's Video Encode counters, summed per sample and averaged; no counter is undefined", () => {
  const csv = [
    '"(PDH-CSV 4.0)","\\\\PC\\GPU Engine(pid_42_luid_0x0_phys_0_eng_3_engtype_VideoEncode)\\Utilization Percentage","\\\\PC\\GPU Engine(pid_99_luid_0x0_phys_0_eng_3_engtype_VideoEncode)\\Utilization Percentage","\\\\PC\\GPU Engine(pid_42_luid_0x0_phys_0_eng_0_engtype_3D)\\Utilization Percentage"',
    '"12/09/2026 10:00:00.001","4.0","50","30"',
    '"12/09/2026 10:00:01.001","6.0","50","30"',
    "Exiting, please wait...",
    "The command completed successfully.",
  ].join("\r\n");
  assert.equal(parseGpuEncode(csv, 42), 5);
  assert.equal(parseGpuEncode(csv, 7), 0, "counters exist but none are this process's");
  assert.equal(parseGpuEncode('"(PDH-CSV 4.0)","\\\\PC\\Foo"\n"12/09/2026 10:00:00.001","1"', 42), undefined);
  assert.equal(parseGpuEncode("", 42), undefined);
});

test("readGpuEncodePct: only on Windows, never throws", async () => {
  assert.equal(await readGpuEncodePct(async () => "x", "linux", 1), undefined);
  assert.equal(await readGpuEncodePct(async () => { throw new Error("no typeperf"); }, "win32", 1), undefined);
  const seen: string[][] = [];
  const csv = '"(PDH-CSV 4.0)","\\\\PC\\GPU Engine(pid_1_x_engtype_VideoEncode)\\Utilization Percentage"\n"12/09/2026 10:00:00.001","3.25"';
  assert.equal(await readGpuEncodePct(async (cmd, args) => { seen.push([cmd, ...args]); return csv; }, "win32", 1), 3.3);
  assert.deepEqual(seen[0]!.slice(0, 1), ["typeperf"]);
});

const sample = (at: string): MeasureResult => ({ at, seconds: 10, platform: "win32", native: nums(), jpeg: nums({ fps: 12 }), verdict: "similar", notes: [] });

test("the results file: small, the last five, atomic, and a damaged or foreign file is ignored", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-measure-"));
  const file = join(dir, "m.json");
  assert.deepEqual(await loadMeasures(file), []);
  for (let i = 1; i <= 7; i++) await saveMeasure(file, sample(`2026-12-09T10:0${i}:00.000Z`));
  const all = await loadMeasures(file);
  assert.equal(all.length, 5);
  assert.equal(all[0]!.at, "2026-12-09T10:03:00.000Z");
  const text = await readFile(file, "utf8");
  assert.ok(text.length < 4000);
  assert.doesNotMatch(text, /Users|home|C:\\/i, "no paths in the file");
  await writeFile(file, '{"not":"a list"}');
  assert.deepEqual(await loadMeasures(file), []);
  await writeFile(file, JSON.stringify([{ at: 1 }, sample("2026-12-09T11:00:00.000Z")]));
  assert.equal((await loadMeasures(file)).length, 1, "a malformed entry is dropped");
  await writeFile(file, "{broken");
  assert.deepEqual(await loadMeasures(file), []);
});

test("MeasureJob: one at a time, follows the phases, ends idle or failed", async () => {
  const job = new MeasureJob();
  let release!: (r: MeasureResult) => void;
  const saved: MeasureResult[] = [];
  assert.equal(job.start(5, (onPhase) => { onPhase("native"); return new Promise<MeasureResult>((res) => (release = res)); }, async (r) => void saved.push(r), () => 123), true);
  assert.deepEqual(job.get(), { state: "running", phase: "native", startedAt: 123, seconds: 5 });
  assert.equal(job.start(5, async () => sample("x"), async () => undefined), false, "a second one is refused");
  release(sample("2026-12-09T10:00:00.000Z"));
  await waitFor(() => job.get().state === "idle");
  assert.deepEqual(job.get(), { state: "idle" });
  assert.equal(saved.length, 1);
  job.start(1, async () => { throw new Error("the screen could not be captured"); }, async () => undefined);
  await waitFor(() => job.get().state === "failed");
  assert.deepEqual(job.get(), { state: "failed", error: "the screen could not be captured" });
  assert.equal(job.start(1, async () => sample("y"), async () => undefined), true, "failed does not block a new run");
});
