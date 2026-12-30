/** The identity check of parts-update.ts moved to kesherd (R202): the golden fixture is what the TypeScript answers today. The first run writes it; later runs compare. cargo test reads the same file. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { cleanSet, partDir, partsRoot, pointerFile, pruneParts, readPointer, writePointer, type PartsPointer } from "./parts-update.js";

const FIXTURE = fileURLToPath(new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/parts_update.jsonl", import.meta.url));
const H = (c: string): string => c.repeat(64);
const set = (version: string, minShell: string, a: string, b: string) => ({
  format: 1,
  version,
  minShell,
  parts: { core: { dir: `core-${a.repeat(12)}`, sha256: H(a) }, ui: { dir: `ui-${b.repeat(12)}`, sha256: H(b) } },
});
const GOOD = set("0.6.700", "0.6.690", "a", "b");
const PREV = set("0.6.698", "0.6.690", "c", "d");

/** Values for cleanSet: good, and wrong in one place each. */
const SETS: unknown[] = [
  GOOD,
  { ...GOOD, extra: 1 },
  { ...GOOD, format: 2 },
  { ...GOOD, format: "1" },
  { ...GOOD, version: "0.6" },
  { ...GOOD, version: "0.6.7\n" },
  { ...GOOD, minShell: 5 },
  { ...GOOD, parts: { core: GOOD.parts.core } },
  { ...GOOD, parts: { core: GOOD.parts.ui, ui: GOOD.parts.ui } },
  { ...GOOD, parts: { ...GOOD.parts, ui: { dir: "ui-../../../etc", sha256: H("b") } } },
  { ...GOOD, parts: { ...GOOD.parts, ui: { dir: `ui-${"B".repeat(12)}`, sha256: H("b") } } },
  { ...GOOD, parts: { ...GOOD.parts, ui: { dir: `ui-${"b".repeat(12)}`, sha256: "xyz" } } },
  { ...GOOD, parts: "no" },
  null,
  "text",
  7,
  [],
];

/** Pointer files for readPointer (text as written on disk). */
const POINTERS: string[] = [
  JSON.stringify({ ...GOOD, previous: null }),
  JSON.stringify({ ...GOOD, previous: PREV }),
  JSON.stringify({ ...GOOD, previous: { ...PREV, format: 3 } }),
  JSON.stringify({ ...GOOD, previous: "x", trial: { tries: 2, at: "2026-12-30T10:00:00.000Z" } }),
  JSON.stringify({ ...GOOD, trial: { tries: 1.5, at: "t" } }),
  JSON.stringify({ ...GOOD, trial: { tries: 0 } }),
  JSON.stringify({ ...GOOD, trial: { tries: 3, at: 12 } }),
  JSON.stringify({ ...GOOD, trial: { tries: 3, at: { a: 1 } } }),
  JSON.stringify({ ...GOOD, trial: { tries: "3", at: "t" } }),
  JSON.stringify({ ...GOOD, trial: { tries: -4, at: "t" } }),
  JSON.stringify({ ...GOOD, trial: { tries: 9007199254740992, at: "t" } }),
  JSON.stringify({ ...GOOD, version: "x" }),
  "not json",
  "",
  "[]",
];

/** Folder listings for pruneParts: a pointer and the names in `parts/`. */
const PRUNES: Array<{ pointer: unknown; names: string[] }> = [
  { pointer: { ...GOOD, previous: PREV }, names: ["core-aaaaaaaaaaaa", "ui-bbbbbbbbbbbb", "core-cccccccccccc", "ui-dddddddddddd", "core-eeeeeeeeeeee", "ui-ffffffffffff", "staging-core-x-1-2", "downloads", "active.json", "last.json", "other", "core-short"] },
  { pointer: { ...GOOD, previous: null }, names: ["core-cccccccccccc", "ui-dddddddddddd", "core-aaaaaaaaaaaa", "staging-ui-y", "notes.txt"] },
  { pointer: "garbage", names: ["core-aaaaaaaaaaaa", "ui-bbbbbbbbbbbb", "downloads", "keep-me"] },
];

test("the parts-update golden fixture is what the TypeScript answers today", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "parts-golden-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const lines: string[] = [];
  const add = (fn: string, input: unknown, out: unknown) => lines.push(JSON.stringify({ fn, in: input, out }));
  for (const [name, sha] of [["core", H("a")], ["ui", "0123456789abcdef".repeat(4)], ["core", "abc"]] as const) add("partDir", { name, sha256: sha }, partDir(name, sha));
  for (const s of SETS) add("cleanSet", s ?? null, cleanSet(s) ?? null);
  for (const [i, text] of POINTERS.entries()) {
    const d = join(dir, `read-${i}`);
    await mkdir(partsRoot(d), { recursive: true });
    await writeFile(pointerFile(d), text);
    add("readPointer", text, (await readPointer(d)) ?? null);
  }
  for (const i of POINTERS.keys()) {
    const p = await readPointer(join(dir, `read-${i}`));
    if (!p) continue;
    const d = join(dir, `write-${i}`);
    await writePointer(d, p);
    add("writePointer", p, await readFile(pointerFile(d), "utf8"));
  }
  for (const [i, c] of PRUNES.entries()) {
    const d = join(dir, `prune-${i}`);
    await mkdir(partsRoot(d), { recursive: true });
    await writeFile(pointerFile(d), typeof c.pointer === "string" ? c.pointer : JSON.stringify(c.pointer));
    for (const n of c.names) {
      if (n.includes(".")) await writeFile(join(partsRoot(d), n), "x");
      else await mkdir(join(partsRoot(d), n, "inner"), { recursive: true });
    }
    const gone = (await pruneParts(d)).sort();
    const left = (await readdir(partsRoot(d))).sort();
    add("pruneParts", c, { gone, left });
    assert.deepEqual([...gone, ...left].sort(), [...c.names, "active.json"].filter((n, k, a) => a.indexOf(n) === k).sort());
  }
  const text = `${lines.join("\n")}\n`;
  if (!existsSync(FIXTURE)) {
    await mkdir(dirname(FIXTURE), { recursive: true });
    await writeFile(FIXTURE, text);
  }
  assert.equal(text, (await readFile(FIXTURE, "utf8")).replaceAll("\r\n", "\n"), "delete tests/fixtures/parts_update.jsonl and run this test to write it again, then cargo test");
});

test("a pointer survives a write and a read", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "parts-rt-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const p = { ...(cleanSet(GOOD) as object), previous: cleanSet(PREV) ?? null, trial: { tries: 1, at: "now" } } as PartsPointer;
  await writePointer(dir, p);
  assert.deepEqual(await readPointer(dir), p);
});
