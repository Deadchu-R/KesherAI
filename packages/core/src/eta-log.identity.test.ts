import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cleanStuckRecords, stuckStopLine, type StuckStopRecord } from "@kesher/shared";
import { etaGroupStats, etaLog, type EtaLogRecord, loadEtaLog, logEtaRuns, resetEtaLog, seedEtaLog } from "./eta-log.js";
import { resumeItemOf, StuckStops } from "./stuck-stops.js";
import { driveName, otherWorkDrive } from "./work-drive.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const T = 1_795_000_000_000;
const run = (o: Record<string, unknown> = {}) => ({ taskId: "r-1", provider: "codex", kind: "code", estMs: 1000, actualMs: 2000, attempt: 1, outcome: "done", endedAt: T, ...o }) as unknown as EtaLogRecord;
const RUNS = [
  run(), run(), run({ attempt: 2, extra: "dropped", title: "no" }), run({ endedAt: T + 1, model: "m", category: "16", size: "S", estSteps: 3, steps: 4.5, rawEstMs: 5, waitedMs: 0 }),
  run({ taskId: "" }), run({ taskId: "x".repeat(201) }), run({ taskId: "x".repeat(200), size: "", model: 7 }), run({ outcome: "other" }), run({ estMs: "1" }), run({ actualMs: null }),
  run({ taskId: "r-2", estMs: 0, actualMs: 500, provider: "מקומי" }), run({ taskId: "r-3", actualMs: 0 }), run({ taskId: "r-4", actualMs: 9000, estMs: 3000 }), run({ taskId: "r-5", actualMs: 100, size: "S" }),
  null, "text",
] as unknown as EtaLogRecord[];

async function eta(file: string, script: { saved?: string; seed: EtaLogRecord[]; add: EtaLogRecord[][] }) {
  resetEtaLog();
  if (script.saved === undefined) await rm(file, { force: true });
  else await writeFile(file, script.saved);
  loadEtaLog(file);
  const read = () => readFile(file, "utf8").catch(() => null);
  const out: unknown[] = [{ records: [...etaLog()] }];
  out.push({ n: seedEtaLog(script.seed), file: await read() });
  for (const list of script.add) out.push({ n: logEtaRuns(list), file: await read() });
  out.push({ stats: etaGroupStats() });
  resetEtaLog();
  return out;
}

const stop = (o: Partial<StuckStopRecord> = {}): StuckStopRecord => ({ kind: "chat", ref: "c-1", title: "Made up", minutes: 15, outcome: "waits", at: T, ...o });
const STOPS = [stop(), stop(), stop({ kind: "task", ref: "r-1", outcome: "requeue", title: "" }), stop({ kind: "task", ref: "r-2", title: "כ".repeat(130), minutes: 1.5 }), ...Array.from({ length: 20 }, (_, i) => stop({ ref: `c-${i + 5}`, at: T + i, outcome: "requeue" }))];
const SAVED = [undefined, "broken", "{}", JSON.stringify([stop({ at: 5 }), stop({ at: 9, ref: "x".repeat(201) }), { kind: "no" }, null, stop({ at: 7, title: "t".repeat(125) }), { ...stop(), minutes: "3" }, { ...stop(), extra: 1, at: 8 }])];

async function stops(file: string, saved: string | undefined, lang: "he" | "en") {
  if (saved === undefined) await rm(file, { force: true });
  else await writeFile(file, saved);
  const told: unknown[] = [];
  const s = new StuckStops({ file, lang: () => lang, phone: (...a) => told.push(["phone", ...a]), lead: (...a) => told.push(["lead", ...a]), resume: (i) => told.push(["resume", i]) });
  const before = await s.recent();
  const answers: boolean[] = [];
  for (const r of STOPS) answers.push(await s.record(r));
  // The write itself, not a fixed wait: a slow disk (Windows) takes longer.
  await (s as unknown as { writes: Promise<void> }).writes;
  return { before, answers, told, after: await s.recent(), file: JSON.parse(await readFile(file, "utf8")) as unknown };
}

test("eta_log identity fixture matches TypeScript", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-eta-"));
  const file = join(dir, "x.json");
  const cases: unknown[] = [];
  for (const script of [
    { seed: RUNS, add: [RUNS, [run({ taskId: "n-1" })], []] },
    { seed: [], add: [[run()]] },
    { saved: JSON.stringify({ seeded: true, records: RUNS }), seed: [run({ taskId: "s" })], add: [[run({ taskId: "n-2" })]] },
    { saved: "broken", seed: [run()], add: [] },
    { saved: "null", seed: [], add: [] },
    { saved: '{"seeded":"yes","records":{}}', seed: [run()], add: [] },
  ]) cases.push({ op: "eta", in: script, out: await eta(file, script) });
  for (const saved of SAVED) for (const lang of ["he", "en"] as const) cases.push({ op: "stops", in: { ...(saved === undefined ? {} : { saved }), lang, stops: STOPS }, out: await stops(file, saved, lang) });
  for (const r of [stop(), stop({ kind: "task", outcome: "requeue" })]) cases.push({ op: "line", in: r, out: [stuckStopLine(r, "he"), stuckStopLine(r, "en"), resumeItemOf(r)] });
  cases.push({ op: "clean", in: 7, out: cleanStuckRecords(7) });
  for (const d of ["E:\\", "E:", "/mnt/x///", "/", "\\\\", "", "a/\\/"]) cases.push({ op: "driveName", in: d, out: driveName(d) });
  for (const [d, system, platform] of [["e:\\work", "C:\\", "win32"], ["c:\\work", "C:\\", "win32"], ["\\\\srv\\x", "C:\\", "win32"], ["work", "C:\\", "win32"], ["", "C:\\", "win32"], ["/kesher-made-up/a/b", "/", "linux"], ["", "/", "linux"]] as const)
    cases.push({ op: "drive", in: [d, system, platform], out: (await otherWorkDrive(d || undefined, system, platform)) ?? null });
  // Retries: a save may still be landing (Windows).
  await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("eta_log", cases);
  assert.deepEqual(readGolden("eta_log").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
