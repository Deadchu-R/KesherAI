/**
 * R240: the identity check of `image-progress.ts` against the Rust port (`kesher-tools/src/image_progress.rs`).
 * With `KESHER_GOLDEN_WRITE=1` it writes the fixture `image_progress` (one `JSON.stringify` line per case); without
 * it, it compares each case as its `JSON.stringify` text with the committed fixture. Made-up data only.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { IMAGE_JOB_HEADER, ImageProgress, imageJobKey } from "./image-progress.js";

const goldenUrl = pathToFileURL(join(import.meta.dirname, "../../../tools/identity/golden.mjs")).href;
const { readGolden, writeGolden } = (await import(goldenUrl)) as {
  readGolden: (name: string) => unknown[];
  writeGolden: (name: string, cases: unknown[]) => void;
};

type Case = Record<string, unknown>;

function buildCases(): Case[] {
  const cases: Case[] = [{ fn: "header", out: IMAGE_JOB_HEADER }];

  const keyCases: unknown[] = [
    "3f2a9c1e-7b1d-4e0a-9a51-2c7d8e9f0a1b",
    "abcdefgh1",
    ["abcdefgh1"],
    ["abcdefgh1", "second"],
    [12345678],
    [],
    undefined,
    "",
    "short",
    "x".repeat(65),
    "x".repeat(64),
    "x".repeat(8),
    "a b c d e f",
    "../../etc/passwd",
    "job-00001",
    "job_00001",
    "job.00001",
    "job/00001",
    "job:00001",
    "job 00001",
    "job\t00001",
    "job\n00001",
    "abcdefgh1\n",
    " abcdefgh1",
    "éééééééé",
    "מחשב-שני",
    12345678,
    null,
    true,
    {},
    { key: "abcdefgh1" },
  ];
  for (const raw of keyCases) cases.push({ fn: "key", in: raw ?? null, out: imageJobKey(raw) ?? null });

  let now = 0;
  const p = new ImageProgress(() => now);
  const set = (key: string, update: Record<string, unknown>) => {
    p.set(key, update as never);
    cases.push({ fn: "set", key, p: update, now, out: p.get(key) ?? null });
  };
  const get = (key: string) => cases.push({ fn: "get", key, now, out: p.get(key) ?? null });
  const done = (key: string) => {
    p.done(key);
    cases.push({ fn: "done", key, now, out: p.get(key) ?? null });
  };

  // Joining updates: a later member replaces the earlier one in place, a new one goes at the end, a preview is kept.
  set("job-00001", { device: "Desk-PC", phase: "queued" });
  set("job-00001", { phase: "sampling", step: 3, steps: 20, preview: "data:image/jpeg;base64,AA" });
  set("job-00001", { step: 4 });
  set("job-00001", { preview: "data:image/jpeg;base64,BB" });
  set("job-00001", { device: "Laptop" });
  set("job-00001", {});
  get("job-00001");
  get("job-99999");

  // A key that is not a plain key is ignored.
  set("bad key", { step: 1 });
  get("bad key");

  // Expiry: kept at exactly KEEP_MS, dropped one millisecond later.
  set("job-00002", { step: 1 });
  now = 10 * 60_000;
  get("job-00002");
  now = 10 * 60_000 + 1;
  get("job-00002");

  // Forgetting a request that answered, and one never seen.
  set("job-00003", { step: 1 });
  done("job-00003");
  done("job-99999");

  // Hebrew, byte for byte.
  set("job-00004", { device: "מחשב-שני", phase: "דוגם", step: 2 });

  // An empty update on a new key stores an empty progress.
  set("job-00005", {});

  // The bound: 70 requests keep only the newest 64.
  for (let i = 0; i < 70; i++) set(`job-${String(i).padStart(5, "0")}`, { step: i });
  get("job-00000");
  get("job-00069");

  return cases;
}

test("image_progress golden fixture is what the TypeScript answers today", () => {
  const cases = buildCases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("image_progress", cases);
  const committed = readGolden("image_progress");
  assert.equal(committed.length, cases.length, "fixture length");
  for (let i = 0; i < cases.length; i++) {
    assert.equal(JSON.stringify(cases[i]), JSON.stringify(committed[i]), `case ${i}`);
  }
});
