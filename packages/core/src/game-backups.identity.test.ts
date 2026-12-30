import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pruneGameBackups } from "./game-backups.js";
// @ts-expect-error plain JavaScript helper without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
type File = { engine: string; name: string; size: number; ageMs: number };
type Case = { name: string; files: File[]; days?: number; maxBytes?: number };

const CASES: Case[] = [
  { name: "empty", files: [] },
  { name: "nothing to remove", files: [{ engine: "unity", name: "a", size: 10, ageMs: DAY }] },
  { name: "older than 30 days", files: [{ engine: "unity", name: "old", size: 10, ageMs: 40 * DAY }, { engine: "unity", name: "a", size: 10, ageMs: 3 * DAY }] },
  {
    name: "size limit, oldest first",
    maxBytes: 20,
    files: [
      { engine: "unity", name: "old", size: 10, ageMs: 40 * DAY },
      { engine: "unity", name: "a", size: 10, ageMs: 3 * DAY },
      { engine: "unity", name: "b", size: 10, ageMs: 2 * DAY },
      { engine: "unity", name: "c", size: 10, ageMs: 1 * DAY },
    ],
  },
  {
    name: "two engines, days",
    days: 2,
    files: [
      { engine: "godot", name: "x", size: 5, ageMs: 5 * DAY },
      { engine: "unreal", name: "y", size: 5, ageMs: 4 * DAY },
      { engine: "godot", name: "z", size: 5, ageMs: 1 * DAY },
    ],
  },
  { name: "exactly at the limits", maxBytes: 20, days: 1, files: [{ engine: "unity", name: "a", size: 10, ageMs: DAY }, { engine: "unity", name: "b", size: 10, ageMs: 500 }] },
  { name: "limit zero removes all", maxBytes: 0, files: [{ engine: "unity", name: "a", size: 1, ageMs: 2000 }, { engine: "unity", name: "b", size: 0, ageMs: 1000 }] },
  { name: "hebrew names", maxBytes: 5, files: [{ engine: "יוניטי", name: "גיבוי", size: 4, ageMs: 9000 }, { engine: "יוניטי", name: "חדש", size: 4, ageMs: 1000 }] },
];

async function run(c: Case) {
  const root = await mkdtemp(join(tmpdir(), "kesher-gbak-id-"));
  try {
    for (const f of c.files) {
      await mkdir(join(root, f.engine), { recursive: true });
      await writeFile(join(root, f.engine, f.name), "x".repeat(f.size));
      const t = new Date(NOW - f.ageMs);
      await utimes(join(root, f.engine, f.name), t, t);
    }
    const o: { now: number; days?: number; maxBytes?: number } = { now: NOW };
    if (c.days !== undefined) o.days = c.days;
    if (c.maxBytes !== undefined) o.maxBytes = c.maxBytes;
    const removed = await pruneGameBackups(root, o);
    const remaining: string[] = [];
    for (const engine of await readdir(root)) for (const n of await readdir(join(root, engine))) remaining.push(`${engine}/${n}`);
    return { ...c, removed, remaining: remaining.sort() };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("game backups: the cases the Rust port is compared with", async () => {
  const cases = [];
  for (const c of CASES) cases.push(await run(c));
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("game_backups", cases);
  const golden = readGolden("game_backups") as unknown[];
  assert.deepEqual(golden.map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
  assert.equal(await pruneGameBackups(join(tmpdir(), "kesher-gbak-id-missing"), { now: NOW }), 0);
});
