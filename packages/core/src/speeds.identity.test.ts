import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Speeds } from "./speeds.js";
// @ts-expect-error plain JavaScript helper without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

type Op = ["record", string, number, number] | ["get", string];

/** Runs the operations on a real `Speeds` over a real file; the time of each sample is replaced by "T". */
async function run(initial: string | null, ops: Op[]) {
  const file = join(await mkdtemp(join(tmpdir(), "kesher-speeds-id-")), "speeds.json");
  if (initial !== null) await writeFile(file, initial, "utf8");
  const speeds = new Speeds(file);
  const gets: unknown[] = [];
  for (const op of ops) {
    if (op[0] === "record") await speeds.record(op[1], op[2], op[3]);
    else gets.push((await speeds.get(op[1])) ?? null);
  }
  // The save is due after 2 seconds; a loaded Windows runner needs far more than a moment on top. The runs wait together.
  await new Promise((r) => setTimeout(r, 6000));
  let saved: string | null = initial;
  const text = await readFile(file, "utf8").catch(() => null);
  if (text !== null && text !== initial) {
    const parsed = JSON.parse(text) as Record<string, { at?: string }>;
    for (const v of Object.values(parsed)) if (v && typeof v === "object" && "at" in v) v.at = "T";
    saved = JSON.stringify(parsed, null, 2);
  }
  return { gets, saved };
}

const inputs: Array<{ initial: string | null; ops: Op[] }> = [
  { initial: null, ops: [["get", "llamacpp/Qwen3-8B-Q4_K_M.gguf"], ["get", "Qwen3-8B-Q4_K_M"]] },
  { initial: null, ops: [["record", "llamacpp/Qwen3-8B-Q4_K_M.gguf", 100, 1000], ["get", "llamacpp/Qwen3-8B-Q4_K_M.gguf"], ["get", "Qwen3-8B-Q4_K_M.gguf"], ["get", "QWEN3-8B-Q4_K_M.GGUF"], ["get", "Qwen3-8B-Q4_K_M"]] },
  { initial: null, ops: [["record", "m.gguf", 100, 1000], ["record", "m.gguf", 200, 1000], ["get", "m.gguf"], ["record", "m.gguf", 200, 1000], ["get", "m.gguf"]] },
  { initial: null, ops: [["record", "m.gguf", 0, 1000], ["record", "m.gguf", 100, 0], ["record", "m.gguf", -50, 1000], ["record", "m.gguf", Number.NaN, 1000], ["record", "m.gguf", 100, Number.POSITIVE_INFINITY], ["get", "m.gguf"], ["record", "m.gguf", 50, 1000], ["get", "m.gguf"]] },
  { initial: "{not json", ops: [["get", "m"], ["record", "m", 80, 1000], ["get", "m"]] },
  { initial: JSON.stringify({ "m.gguf": { tps: 41.26, n: 4, at: "2026-01-01T00:00:00.000Z" }, other: { tps: 7, n: 1, at: "x" } }), ops: [["get", "m.gguf"], ["get", "other"], ["record", "m.gguf", 333, 7000], ["get", "m.gguf"]] },
  { initial: "{}", ops: [["get", "a"], ["record", "a/b", 10, 3000], ["get", "a/b"], ["get", "b"]] },
  { initial: null, ops: [["record", "מודל/שלום-עולם.GGUF", 90, 1500], ["get", "שלום-עולם"], ["get", "מודל/שלום-עולם.GGUF"], ["record", "", 10, 1000], ["get", ""]] },
  { initial: null, ops: [["record", "x.gguf.gguf", 10, 3000], ["get", "x.gguf"], ["record", "dir/", 1, 7], ["get", "dir/"]] },
];

test("Speeds: the cases the Rust port reads (fixture speeds)", async () => {
  const ids = ["llamacpp/Qwen3-8B-Q4_K_M.gguf", "Qwen3-8B-Q4_K_M", "plain-model", "a/b/c.GGuf", "", "dir/", "שלום.gguf", "ABC.gguf.GGUF"];
  const keyCases = ids.map((id) => ({ in: { keys: id }, out: Speeds.keys(id) }));
  const runs = await Promise.all(inputs.map(async (i) => ({ in: { initial: i.initial, ops: i.ops }, out: await run(i.initial, i.ops) })));
  const cases = [...keyCases, ...runs];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("speeds", cases);
  const golden = readGolden("speeds") as unknown[];
  assert.equal(golden.length, cases.length);
  golden.forEach((g, i) => assert.equal(JSON.stringify(g), JSON.stringify(cases[i])));
});
