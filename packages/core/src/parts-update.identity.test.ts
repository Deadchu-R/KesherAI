import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import type { ManifestPart } from "./parts-manifest.js";
import { PartsUpdater, cleanSet, partDir, partsDownloadDir, partsRoot, pointerFile, pruneParts, readPointer, unpackPart, writePointer, type PartsPointer } from "./parts-update.js";

/** The identity cases for parts-update.ts: the Rust port (kesher-core `parts_update`) must give the same answers. Made-up data only. */

type Case = { op: string; input: unknown; output: unknown };

const sha = (c: string): string => c.repeat(64);
const slash = (p: string): string => p.replaceAll("\\", "/");
const ZIP_TIME = new Date(2026, 0, 1);

/** A fresh data folder; `fn` gets it and it is deleted afterwards. */
async function withDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "kesher-parts-id-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Every file under `dir` as `relative path -> text`, sorted by path; empty folders as `path/ -> ""`. */
async function listing(dir: string, rel = ""): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const names = (await readdir(join(dir, rel)).catch(() => [] as string[])).sort();
  for (const n of names) {
    const r = rel ? `${rel}/${n}` : n;
    if ((await stat(join(dir, r))).isDirectory()) {
      const inner = await listing(dir, r);
      if (Object.keys(inner).length === 0) out[`${r}/`] = "";
      Object.assign(out, inner);
    } else out[r] = await readFile(join(dir, r), "utf8");
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

async function put(dir: string, files: Record<string, string>): Promise<void> {
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), text);
  }
}

const set = (version: string, c: string, u: string, minShell = "1.0.0") => ({
  format: 1,
  version,
  minShell,
  parts: { core: { dir: `core-${c.repeat(12)}`, sha256: sha(c) }, ui: { dir: `ui-${u.repeat(12)}`, sha256: sha(u) } },
});

const cases: Case[] = [];

// partDir
for (const [name, s] of [["core", sha("a")], ["ui", "0123456789abcdef0123"], ["core", "short"], ["ui", ""], ["core", "אבגדהוזחטיכלמנס"]] as const) {
  cases.push({ op: "partDir", input: { name, sha256: s }, output: partDir(name, s) });
}

// paths
for (const dataDir of ["data", "/home/user/kesher", "/home/user/נתונים", "", "a b/c"]) {
  cases.push({
    op: "paths",
    input: { dataDir },
    output: { root: slash(partsRoot(dataDir)), pointer: slash(pointerFile(dataDir)), downloads: slash(partsDownloadDir(dataDir)) },
  });
}

// cleanSet: wrong types, missing parts, bad names, Hebrew
const good = set("1.2.3", "a", "b");
const variants: unknown[] = [
  good,
  null,
  undefined,
  "text",
  7,
  [],
  {},
  { ...good, format: 2 },
  { ...good, format: "1" },
  { ...good, format: 1.0 },
  { ...good, version: "1.2" },
  { ...good, version: "1.2.3.4" },
  { ...good, version: "1.2.x" },
  { ...good, version: 123 },
  { ...good, minShell: "v1.0.0" },
  { ...good, minShell: undefined },
  { ...good, parts: undefined },
  { ...good, parts: "core" },
  { ...good, parts: { core: good.parts.core } },
  { ...good, parts: { core: good.parts.core, ui: null } },
  { ...good, parts: { core: good.parts.core, ui: "x" } },
  { ...good, parts: { core: { dir: "ui-" + "b".repeat(12), sha256: sha("b") }, ui: good.parts.ui } },
  { ...good, parts: { core: { dir: "core-" + "A".repeat(12), sha256: sha("a") }, ui: good.parts.ui } },
  { ...good, parts: { core: { dir: "core-" + "a".repeat(11), sha256: sha("a") }, ui: good.parts.ui } },
  { ...good, parts: { core: { dir: "../core-" + "a".repeat(12), sha256: sha("a") }, ui: good.parts.ui } },
  { ...good, parts: { core: { dir: "core-" + "a".repeat(12) + "\n", sha256: sha("a") }, ui: good.parts.ui } },
  { ...good, parts: { core: { dir: "core-" + "a".repeat(12), sha256: sha("a").toUpperCase() }, ui: good.parts.ui } },
  { ...good, parts: { core: { dir: "core-" + "a".repeat(12), sha256: "abc" }, ui: good.parts.ui } },
  { ...good, parts: { core: { dir: "core-" + "a".repeat(12), sha256: 5 }, ui: good.parts.ui } },
  { ...good, parts: { core: { dir: 5, sha256: sha("a") }, ui: good.parts.ui } },
  { ...good, parts: { ...good.parts, extra: { dir: "x", sha256: "y" } }, note: "נוסף" },
  { ...good, version: "גרסה" },
  { ...good, previous: set("1.0.0", "c", "d") },
];
for (const v of variants) cases.push({ op: "cleanSet", input: v === undefined ? null : v, output: cleanSet(v) ?? null });

// readPointer
const pointerTexts: Array<string | null> = [
  null,
  "",
  "not json",
  "null",
  "[]",
  JSON.stringify(good),
  JSON.stringify({ ...good, previous: set("1.0.0", "c", "d") }),
  JSON.stringify({ ...good, previous: { format: 2 } }),
  JSON.stringify({ ...good, previous: "x" }),
  JSON.stringify({ ...good, previous: 0 }),
  JSON.stringify({ ...good, previous: set("1.0.0", "c", "d"), trial: { tries: 2, at: "2026-12-01T10:00:00.000Z" } }),
  JSON.stringify({ ...good, trial: { tries: 0, at: "בדיקה" } }),
  JSON.stringify({ ...good, trial: { tries: 1.5, at: "x" } }),
  JSON.stringify({ ...good, trial: { tries: "1", at: "x" } }),
  JSON.stringify({ ...good, trial: { tries: 9007199254740992, at: "x" } }),
  JSON.stringify({ ...good, trial: { tries: 9007199254740991, at: "x" } }),
  JSON.stringify({ ...good, trial: { tries: 3 } }),
  JSON.stringify({ ...good, trial: { tries: 3, at: null } }),
  JSON.stringify({ ...good, trial: { tries: 3, at: 42 } }),
  JSON.stringify({ ...good, trial: { tries: 3, at: true } }),
  JSON.stringify({ ...good, trial: { tries: 3, at: [1, null, "a"] } }),
  JSON.stringify({ ...good, trial: { tries: 3, at: { a: 1 } } }),
  JSON.stringify({ ...good, trial: "x" }),
  JSON.stringify({ ...good, trial: 5 }),
  JSON.stringify({ ...good, trial: [] }),
  '{"format":1,"format":2}',
];
for (const text of pointerTexts) {
  await withDir(async (dir) => {
    if (text !== null) await put(dir, { "parts/active.json": text });
    cases.push({ op: "readPointer", input: { pointer: text }, output: (await readPointer(dir)) ?? null });
  });
}

// writePointer
const pointers: PartsPointer[] = [
  { ...set("1.2.3", "a", "b"), previous: null } as PartsPointer,
  { ...set("1.2.3", "a", "b"), previous: set("1.0.0", "c", "d") as PartsPointer, trial: { tries: 0, at: "2026-12-01T10:00:00.000Z" } } as PartsPointer,
  { ...set("2.0.0", "e", "f", "1.5.0"), previous: null, trial: { tries: 4, at: "בדיקה \"מצוטטת\" \\ \n" } } as PartsPointer,
];
for (const p of pointers) {
  await withDir(async (dir) => {
    await writePointer(dir, p);
    cases.push({ op: "writePointer", input: p, output: { text: await readFile(pointerFile(dir), "utf8"), readBack: (await readPointer(dir)) ?? null } });
  });
}

// pruneParts
type Entry = { name: string; kind: "dir" | "file" };
const d = (name: string): Entry => ({ name, kind: "dir" });
const f = (name: string): Entry => ({ name, kind: "file" });
const prunes: Array<{ pointer: string | null; entries: Entry[] | null }> = [
  { pointer: null, entries: null },
  { pointer: null, entries: [] },
  { pointer: null, entries: [d("core-" + "a".repeat(12)), d("ui-" + "b".repeat(12)), d("staging-core-x-1-2"), d("downloads"), f("last.json"), d("other")] },
  {
    pointer: JSON.stringify({ ...set("1.2.3", "a", "b"), previous: set("1.0.0", "c", "d") }),
    entries: [d("core-" + "a".repeat(12)), d("ui-" + "b".repeat(12)), d("core-" + "c".repeat(12)), d("ui-" + "d".repeat(12)), d("core-" + "e".repeat(12)), d("ui-" + "f".repeat(12)), d("staging-ui-1"), f("staging-file"), d("downloads"), f("active.json"), f("last.json"), d("core-short"), d("נתונים")],
  },
  { pointer: JSON.stringify(set("1.2.3", "a", "b")), entries: [d("core-" + "c".repeat(12)), d("core-" + "a".repeat(12)), d("ui-" + "b".repeat(12))] },
  { pointer: "not json", entries: [d("core-" + "a".repeat(12)), d("downloads")] },
];
for (const p of prunes) {
  await withDir(async (dir) => {
    if (p.entries) {
      await mkdir(partsRoot(dir), { recursive: true });
      for (const e of p.entries) {
        if (e.kind === "dir") await put(dir, { [`parts/${e.name}/file.txt`]: "x", [`parts/${e.name}/sub/inner.txt`]: "y" });
        else await put(dir, { [`parts/${e.name}`]: "z" });
      }
    }
    if (p.pointer !== null) await put(dir, { "parts/active.json": p.pointer });
    const gone = (await pruneParts(dir)).sort();
    const left = (await readdir(partsRoot(dir)).catch(() => [] as string[])).sort();
    cases.push({ op: "pruneParts", input: p, output: { gone, left } });
  });
}

// unpackPart
const zip = (files: Record<string, string>): Uint8Array => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])), { mtime: ZIP_TIME });
const b64 = (u: Uint8Array): string => Buffer.from(u).toString("base64");
const unpacks: Array<{ part: ManifestPart; zip: Uint8Array; pre: Record<string, string> }> = [
  { part: { name: "core", file: "core-1.2.3.zip", sha256: sha("a"), size: 10 }, zip: zip({ "packages/core/dist/index.js": "export const v = 1;", "packages/shared/dist/index.js": "export {};" }), pre: {} },
  { part: { name: "ui", file: "ui-1.2.3.zip", sha256: sha("b"), size: 10 }, zip: zip({ "index.html": "<p>שלום עולם</p>", "assets/app.js": "1" }), pre: {} },
  { part: { name: "ui", file: "ui-1.2.3.zip", sha256: sha("c"), size: 10 }, zip: zip({ "קובץ/דף.html": "<p>עברית</p>" }), pre: {} },
  { part: { name: "ui", file: "ui-1.2.3.zip", sha256: sha("d"), size: 10 }, zip: zip({}), pre: {} },
  { part: { name: "core", file: "core-bad.zip", sha256: sha("e"), size: 10 }, zip: strToU8("this is not a zip at all"), pre: {} },
  { part: { name: "core", file: "core-bad.zip", sha256: sha("e"), size: 10 }, zip: new Uint8Array(0), pre: {} },
  { part: { name: "core", file: "core-1.2.3.zip", sha256: sha("a"), size: 10 }, zip: zip({ "new.js": "new" }), pre: { [`parts/core-${"a".repeat(12)}/.complete`]: sha("a"), [`parts/core-${"a".repeat(12)}/old.js`]: "old" } },
  { part: { name: "core", file: "core-1.2.3.zip", sha256: sha("f"), size: 10 }, zip: zip({ "new.js": "new" }), pre: { [`parts/core-${"f".repeat(12)}/half.js`]: "half" } },
  { part: { name: "ui", file: "ui-1.2.3.zip", sha256: sha("1"), size: 10 }, zip: zip({ "a/b/c/d.txt": "deep", "top.txt": "" }), pre: { "parts/active.json": "{}" } },
  { part: { name: "core", file: "core-short.zip", sha256: "abc", size: 10 }, zip: zip({ "x.js": "1" }), pre: {} },
];
for (const u of unpacks) {
  await withDir(async (dir) => {
    await put(dir, u.pre);
    let result: { ok: true; name: string } | { ok: false; error: string };
    try {
      result = { ok: true, name: await unpackPart(dir, u.part, u.zip) };
    } catch (err) {
      result = { ok: false, error: (err as Error).message };
    }
    cases.push({ op: "unpackPart", input: { part: { name: u.part.name, file: u.part.file, sha256: u.part.sha256 }, zip: b64(u.zip), pre: u.pre }, output: { ...result, files: await listing(join(dir, "parts")) } });
  });
}

// PartsUpdater: the state at start, load(), fallback(), base
type UpdaterInput = {
  shellVersion: string;
  repo: string;
  active?: { version: string; hashes: Record<string, string> };
  base?: string;
  last?: string | null;
  steps: Array<"load" | { fallback: string }>;
  throwOnFallback?: boolean;
  pre?: Record<string, string>;
};
const updaters: UpdaterInput[] = [
  { shellVersion: "1.0.0", repo: "owner/repo", steps: [] },
  { shellVersion: "1.0.0", repo: "owner/repo", base: "http://localhost:1/x", steps: [] },
  { shellVersion: "1.0.0", repo: "owner/repo", active: { version: "1.2.0", hashes: { core: sha("a") } }, steps: [] },
  { shellVersion: "1.2.0", repo: "owner/repo", active: { version: "1.2.0", hashes: { core: sha("a") } }, steps: [] },
  { shellVersion: "1.3.0", repo: "owner/repo", active: { version: "1.2.0", hashes: {} }, steps: [] },
  { shellVersion: "v1.0.0", repo: "owner/repo", active: { version: "1.0.1", hashes: { ui: sha("b") } }, steps: [] },
  { shellVersion: "1.2", repo: "owner/repo", active: { version: "1.2.1", hashes: {} }, steps: [] },
  { shellVersion: "1.0.0-beta", repo: "owner/repo", active: { version: "1.0.0-1", hashes: {} }, steps: [] },
  { shellVersion: "1.9.0", repo: "owner/repo", active: { version: "1.10.0", hashes: {} }, steps: [] },
  { shellVersion: "abc", repo: "owner/repo", active: { version: "0.0.1", hashes: {} }, steps: [] },
  { shellVersion: "1.0.0", repo: "owner/repo", last: null, steps: ["load"] },
  { shellVersion: "1.0.0", repo: "owner/repo", last: "null", steps: ["load"] },
  { shellVersion: "1.0.0", repo: "owner/repo", last: '"text"', steps: ["load"] },
  { shellVersion: "1.0.0", repo: "owner/repo", last: "[]", steps: ["load"] },
  { shellVersion: "1.0.0", repo: "owner/repo", last: '{"version":5}', steps: ["load"] },
  { shellVersion: "1.0.0", repo: "owner/repo", last: JSON.stringify({ version: "1.1.0", parts: ["core"], bytes: 12, at: "2026-12-01T10:00:00.000Z", ok: true }), steps: ["load"] },
  { shellVersion: "1.0.0", repo: "owner/repo", last: JSON.stringify({ version: "1.1.0", parts: ["ui"], bytes: 9, at: "2026-12-01T10:00:00.000Z", ok: false }), steps: ["load"] },
  { shellVersion: "1.0.0", repo: "owner/repo", last: JSON.stringify({ version: "1.1.0" }), steps: ["load"] },
  { shellVersion: "1.0.0", repo: "owner/repo", last: JSON.stringify({ version: "גרסה", parts: [], bytes: 0, at: "בדיקה", ok: true }), steps: ["load"] },
  { shellVersion: "1.0.0", repo: "owner/repo", active: { version: "1.1.0", hashes: {} }, last: JSON.stringify({ version: "1.1.0", parts: ["core", "ui"], bytes: 100, at: "2026-12-01T10:00:00.000Z", ok: true, pending: true }), steps: ["load"] },
  { shellVersion: "1.0.0", repo: "owner/repo", last: JSON.stringify({ version: "1.1.0", parts: ["core"], bytes: 100, at: "2026-12-01T10:00:00.000Z", ok: true, pending: true }), steps: ["load"] },
  { shellVersion: "1.0.0", repo: "owner/repo", last: JSON.stringify({ version: "1.1.0", pending: true }), steps: ["load"] },
  { shellVersion: "1.0.0", repo: "owner/repo", last: JSON.stringify({ version: "1.1.0", parts: null, bytes: "x", at: 5, ok: true, pending: 0 }), steps: ["load"] },
  { shellVersion: "1.0.0", repo: "owner/repo", last: JSON.stringify({ version: "1.1.0", parts: null, bytes: "x", at: 5, ok: true, pending: "yes" }), steps: ["load"] },
  { shellVersion: "1.0.0", repo: "owner/repo", steps: [{ fallback: "the full installer is needed (shell)" }] },
  { shellVersion: "1.0.0", repo: "owner/repo", steps: [{ fallback: "שגיאה בהורדה" }], throwOnFallback: true },
  { shellVersion: "1.0.0", repo: "owner/repo", last: JSON.stringify({ version: "1.1.0", parts: ["core"], bytes: 1, at: "x", ok: true, pending: true }), steps: ["load", { fallback: "again" }] },
  { shellVersion: "1.0.0", repo: "owner/repo", last: JSON.stringify({ version: "1.1.0", parts: ["core"], bytes: 1, at: "x", ok: true }), steps: ["load", { fallback: "after" }] },
];
for (const u of updaters) {
  await withDir(async (dir) => {
    if (u.last != null) await put(dir, { "parts/last.json": u.last });
    const fallbacks: string[] = [];
    const up = new PartsUpdater({
      dataDir: dir,
      repo: u.repo,
      keys: [],
      shellVersion: u.shellVersion,
      active: u.active as never,
      base: u.base,
      onFallback: (reason) => {
        fallbacks.push(reason);
        if (u.throwOnFallback) throw new Error("installer failed");
      },
    });
    let loadError = false;
    for (const s of u.steps) {
      if (s === "load") await up.load().catch(() => (loadError = true));
      else (up as unknown as { fallback(r: string): void }).fallback(s.fallback);
    }
    await new Promise((r) => setTimeout(r, 20));
    const lastText = await readFile(join(dir, "parts/last.json"), "utf8").catch(() => null);
    cases.push({ op: "updater", input: u, output: { state: up.state(), base: (up as unknown as { base: string }).base, loadError, fallbacks, lastText } });
  });
}

test("parts-update: the cases match the golden file the Rust port reads", () => {
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("parts_update", cases);
  const golden = readGolden("parts_update") as unknown[];
  assert.equal(golden.length, cases.length);
  for (let i = 0; i < cases.length; i++) assert.equal(JSON.stringify(golden[i]), JSON.stringify(cases[i]), `case ${i} (${cases[i]!.op})`);
});
