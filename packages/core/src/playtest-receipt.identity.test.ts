import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  anomalySeverity, buildReceipt, detectAnomalies, findReceiptFiles, loadReceipt, receiptDir,
  receiptToolOutput, saveReceipt,
} from "./playtest-receipt.js";

const id = "00000000-0000-4000-8000-000000000077";
const stamp = "2026-12-29T10:11:12.000Z";
const project = "משחק";
const date = "2026-12-29";
const base = "data/playtest-receipts/" + project;
const rel = date + "/" + id + ".json";

const position = (x = 0, y = 0, z = 0) => ({ x, y, z });
const sample = (t_ms: number, x = 0, y = 0, fps?: number) => ({
  t_ms, position: position(x, y), ...(fps === undefined ? {} : { fps }),
});
const log = (category: string, kind = "error", text = "תקלה") => ({ kind, category, text });
const posix = (path: string) => path.split(sep).join("/");

type Disk = Record<string, string | null>;
type BuildArgs = Parameters<typeof buildReceipt>;

function invoke<A extends unknown[], R>(fn: (...args: A) => R, args: unknown[]): R {
  // The wire inputs deliberately include values outside the TypeScript signatures.
  return fn(...args as A);
}

function stableReceipt(args: unknown[]) {
  const receipt = invoke(buildReceipt, args);
  assert.match(receipt.receipt_id, /^[a-f0-9-]{36}$/);
  assert.equal(new Date(receipt.timestamp_utc).toISOString(), receipt.timestamp_utc);
  return { ...receipt, receipt_id: id, timestamp_utc: stamp };
}

test("playtest receipt Rust identity", async (t) => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const scratch = join(root, ".kesher-tmp");
  await mkdir(scratch, { recursive: true });
  assert.equal(await realpath(scratch), join(await realpath(root), ".kesher-tmp"));
  const work = await mkdtemp(join(scratch, "playtest-receipt-"));
  assert.equal(dirname(resolve(work)), resolve(scratch));
  t.after(() => rm(work, { recursive: true, force: true }));

  const cases: unknown[] = [];
  async function add(fn: string, label: string, args: unknown[], call: () => unknown, disk?: Disk) {
    let result;
    try {
      result = { ok: await call() };
    } catch (error) {
      assert.ok(error instanceof Error);
      result = { error: error.message };
    }
    cases.push({ fn, label, args, ...(disk === undefined ? {} : { disk }), result });
  }

  const pathCases = [
    ["Hebrew", "data//./", project, date],
    ["empty root", "", "game", date],
    ["normalized root", "data/../store", "game", date],
    ["empty project", "data", "", date],
    ["empty date", "data", project, ""],
    ["escape", "data", "x/../../other", date],
    ["dot date", "data", project, ".."],
    ["wrong type", "data", 42, date],
    ["object project", "data", {}, date],
    ["UTF-16 boundary", "data", "😀".repeat(60), date],
    ["UTF-16 overflow", "data", "😀".repeat(61), date],
    ["reserved punctuation", "data", project, "bad\\date"],
  ] as const;
  for (const [label, ...args] of pathCases) {
    await add("receiptDir", label, args, () => posix(invoke(receiptDir, args)));
  }

  const combined = Array.from({ length: 7 }, (_, i) => sample(i * 1100, i === 3 ? 120 : 0, i >= 3 ? -110 : 0, 8));
  const detectCases: Array<[string, unknown[]]> = [
    ["empty", [[], []]],
    ["wrong samples type", [null, []]],
    ["wrong logs type", [[], {}]],
    ["all detectors", [combined, [log("LogShaderCompilers"), log("sHaDeR"), log("Shader", "warn")]]],
    ["normal motion", [[0, 1000, 2000, 6000].map((time, i) => ({
      ...sample(time, i), velocity: position(1), fps: 60,
    })), []]],
    ["repeated stuck periods", [[0, 5000, 6000, 11000].map((time) => sample(time)), []]],
    ["FPS recovery and omitted FPS", [[8, 8, 30, 8, 8, undefined, 8, 8].map((fps, i) => sample(i, 0, 0, fps)), []]],
    ["override and Hebrew category", [[sample(0, 0, -8, 32), sample(500, 2.25, -8, 32)], [log("מנוע צללים")], {
      stuckThreshold: 1, stuckDuration: 500, fallThreshold: -5, clipSpeed: 2,
      fpsThreshold: 40, fpsSampleCount: 2, shaderCategories: ["צללים"],
    }]],
    ["duplicate and reversed time", [[sample(10, 5), sample(10, 900), sample(5, 0)], []]],
    ["clip reads the newer position first", [[
      sample(1000, 0, -101), { t_ms: 1000 }, { t_ms: 2000, position: null },
    ], []]],
    ["fall and FPS at threshold", [[sample(0, 0, -100, 15)], []]],
    ["wrong shader categories type", [[], [log("Shader")], { shaderCategories: 17 }]],
    ["warning only", [[], [log("Shader", "warn")]]],
  ];
  for (const [label, args] of detectCases) {
    await add("detectAnomalies", label, args, () => invoke(detectAnomalies, args));
  }

  const kinds = ["STUCK", "FALL_THROUGH", "CLIP", "SHADER_ERROR", "FPS_DROP"] as const;
  for (const kind of [...kinds, "", "תקלה", 12, null]) {
    await add("anomalySeverity", String(kind), [kind], () => invoke(anomalySeverity, [kind]));
  }

  const buildCases: Array<[string, BuildArgs]> = kinds.map((kind, i) => [
    kind,
    [
      { kind, sampleIndex: 0, t_ms: 4250, reason: "חריגה" },
      { t_ms: 4250, position: { z: -0.25, y: -120, x: 3.25 }, ...(i ? { fps: 9 } : {}) },
      i ? "unreal" : "unity",
      project, "שלב", i ? [] : [log("Shader") as BuildArgs[5][number]],
      "shots/תמונה.png", 30, "סיור",
    ],
  ]);
  for (const [label, args] of [
    ...buildCases,
    ["empty strings", [buildCases[0]![1][0], sample(0), "", "", "", [], "", 0, ""]],
    ["wrong sample type", [buildCases[0]![1][0], 42, ...buildCases[0]![1].slice(2)]],
    ["unknown Hebrew kind", [{ kind: "תקלה", t_ms: 0 }, sample(0), ...buildCases[0]![1].slice(2)]],
  ] as Array<[string, unknown[]]>) {
    await add("buildReceipt", label, args, () => stableReceipt(args));
  }

  for (const [kind, args] of buildCases) {
    const receipt = stableReceipt(args);
    await add("receiptToolOutput", kind, [receipt], () => receiptToolOutput(receipt));
  }
  const receipt = stableReceipt(buildCases[0]![1]);
  const longLog = { ...receipt, engine_log_trace: Array.from({ length: 6 }, (_, i) => ({
    kind: "warning" as const, category: "מנוע", text: i === 0 ? "😀א".repeat(90) : String(i),
  })) };
  for (const [label, value, shot] of [
    ["Hebrew screenshot and limited logs", longLog, { path: "shots/תמונה.PNG", size: 1234 }],
    ["large coordinate rounding ties", {
      ...receipt,
      player_transform: {
        ...receipt.player_transform,
        position: position(1_000_000_000_000_000.25, -1_000_000_000_000_000.25, 1_000_000_000_000_000.75),
      },
    }, undefined],
    ["non-image", receipt, { path: "shots/note.txt", size: 10 }],
    ["empty path", receipt, { path: "", size: 0 }],
    ["false screenshot", receipt, false],
    ["wrong screenshot path type", receipt, { path: 42 }],
    ["empty receipt", {}, undefined],
    ["unknown kind", { ...receipt, anomaly_type: "תקלה" }, undefined],
    ["wrong receipt type", null, undefined],
  ] as const) {
    const args = shot === undefined ? [value] : [value, shot];
    await add("receiptToolOutput", label, args, () => invoke(receiptToolOutput, args));
  }

  let diskIndex = 0;
  async function storage(
    fn: string, label: string, args: unknown[], disk: Disk,
    call: (data: string, run: string) => unknown,
  ) {
    const run = join(work, String(diskIndex++));
    for (const [name, contents] of Object.entries(disk)) {
      const path = join(run, name);
      await mkdir(contents === null ? path : dirname(path), { recursive: true });
      if (contents !== null) await writeFile(path, contents, "utf8");
    }
    await add(fn, label, ["data", ...args], () => call(join(run, "data"), run), disk);
  }

  for (const [label, name, value] of [
    ["Hebrew receipt", project, receipt],
    ["empty receipt", project, {}],
    ["empty date", project, { ...receipt, timestamp_utc: "" }],
    ["wrong timestamp type", project, { ...receipt, timestamp_utc: 42 }],
    ["interpolated id", project, { timestamp_utc: "2026-12-29", receipt_id: 42, note: "שלום" }],
    ["invalid project", "../other", receipt],
  ] as const) {
    await storage("saveReceipt", label, [name, value], {}, async (data, run) => {
      const file = await invoke(saveReceipt, [data, name, value]);
      return { path: posix(relative(run, file)), text: await readFile(file, "utf8") };
    });
  }

  const files: Disk = {
    [base + "/2026-12-28/" + id + ".json"]: JSON.stringify({ note: "ראשון" }),
    [base + "/" + rel]: JSON.stringify(receipt),
    [base + "/" + date + "/other.JSON"]: "{}",
    [base + "/" + date + "/nested.json"]: null,
    [base + "/outside.json"]: "{}",
  };
  for (const [label, name, disk] of [
    ["Hebrew dates, filters and directories", project, files],
    ["empty", project, { [base]: null }],
    ["missing", project, {}],
    ["invalid", "a/b", files],
    ["wrong project type", 42, {}],
    ["base is a file", project, { [base]: "not a folder" }],
  ] as Array<[string, unknown, Disk]>) {
    await storage("findReceiptFiles", label, [name], disk, async (data) =>
      (await invoke(findReceiptFiles, [data, name])).map(posix));
  }

  for (const [label, name, lookup, disk] of [
    ["first exact basename", project, id, files],
    ["Hebrew id", project, "קבלה", { [base + "/" + date + "/קבלה.json"]: JSON.stringify(receipt) }],
    ["missing id", project, "", files],
    ["invalid project", "", id, files],
    ["wrong id type matches filename", project, 42, { [base + "/" + date + "/42.json"]: "false" }],
    ["JSON.parse ordering and numbers", project, id, {
      [base + "/" + rel]: '{"z":1.0,"20":2e1,"3":3,"z":4.0,"-0":-0}',
    }],
    ["wrong project type", 42, id, {}],
    ["empty JSON file", project, id, { [base + "/" + rel]: "" }],
  ] as Array<[string, unknown, unknown, Disk]>) {
    await storage("loadReceipt", label, [name, lookup], disk, (data) => invoke(loadReceipt, [data, name, lookup]));
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("playtest_receipt", cases);
  const golden: unknown[] = readGolden("playtest_receipt");
  assert.equal(cases.length, golden.length);
  for (const [index, actual] of cases.entries()) {
    assert.equal(JSON.stringify(actual), JSON.stringify(golden[index]), "case " + (index + 1));
  }
});
