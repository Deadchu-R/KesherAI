import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
// @ts-expect-error The golden helper is plain JavaScript.
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { PART_ZIP_LIMITS, PartsUpdater, cleanSet, partDir, partsDownloadDir, partsRoot, pointerFile, pruneParts, readPointer, unpackPart, writePointer, type PartsPointer } from "./parts-update.js";

/** The identity cases of parts-update.ts: the Rust port (`parts_update.rs`) must give the same results. Made-up data only. */

const fwd = (s: string): string => s.replaceAll("\\", "/");
const SHA = "a".repeat(64);
const SHA2 = "0123456789abcdef".repeat(4);
const part = (name: string, sha = SHA) => ({ dir: partDir(name as "core" | "ui", sha), sha256: sha });
const set = (version = "1.2.0") => ({ format: 1, version, minShell: "1.0.0", parts: { core: part("core"), ui: part("ui", SHA2) } });

/** Every file under a folder as relative `/` path → text, in sorted order. */
async function snapshot(root: string, rel = ""): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const names = (await readdir(join(root, rel), { withFileTypes: true }).catch(() => [])).sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const e of names) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) Object.assign(out, await snapshot(root, r));
    else out[r] = await readFile(join(root, r), "utf8");
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

async function put(root: string, files: Record<string, string>): Promise<void> {
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), text);
  }
}

const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex");
const ZIP_TIME = new Date(2026, 0, 1);
const zipOf = (files: Record<string, string>): Uint8Array => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])), { mtime: ZIP_TIME });

async function build(): Promise<unknown[]> {
  const cases: unknown[] = [];
  const tmp = async <T>(fn: (dir: string) => Promise<T>): Promise<T> => {
    const dir = await mkdtemp(join(tmpdir(), "kesher-parts-id-"));
    try {
      return await fn(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  cases.push({ fn: "PART_ZIP_LIMITS", out: PART_ZIP_LIMITS });
  for (const dataDir of ["data", "", "נתונים/קשר"]) cases.push({ fn: "paths", dataDir, out: { root: fwd(partsRoot(dataDir)), pointer: fwd(pointerFile(dataDir)), downloads: fwd(partsDownloadDir(dataDir)) } });
  for (const [name, sha] of [["core", SHA], ["ui", "abc"], ["ui", ""], ["core", "שלום עולם, זה ארוך מאוד"]] as const) cases.push({ fn: "partDir", name, sha, out: partDir(name, sha) });

  const sets: unknown[] = [
    set(), null, undefined, 5, "text", [], {}, { ...set(), format: 2 }, { ...set(), format: "1" }, { ...set(), version: "1.2" }, { ...set(), version: "1.2.0\n" }, { ...set(), version: 120 },
    { ...set(), minShell: "x.y.z" }, { ...set(), minShell: "١.٢.٣" }, { ...set(), version: "שלום" }, { ...set(), parts: null }, { ...set(), parts: [] }, { ...set(), parts: "core" },
    { ...set(), parts: { core: part("core") } }, { ...set(), parts: { core: part("ui"), ui: part("ui", SHA2) } }, { ...set(), parts: { core: { dir: "../evil", sha256: SHA }, ui: part("ui", SHA2) } },
    { ...set(), parts: { core: { dir: "core-AAAAAAAAAAAA", sha256: SHA }, ui: part("ui", SHA2) } }, { ...set(), parts: { core: { dir: "core-aaaaaaaaaaaa", sha256: "abc" }, ui: part("ui", SHA2) } },
    { ...set(), parts: { core: { dir: "core-aaaaaaaaaaaa\n", sha256: SHA }, ui: part("ui", SHA2) } }, { ...set(), parts: { core: { dir: 7, sha256: SHA }, ui: part("ui", SHA2) } },
    { ...set(), parts: { core: "x", ui: part("ui", SHA2) } }, { ...set(), parts: { core: part("core"), ui: part("ui", SHA2), extra: 1 }, extra: true }, { format: 1.0, version: "10.20.30", minShell: "0.0.0", parts: { ui: part("ui", SHA2), core: part("core") } },
  ];
  for (const input of sets) cases.push({ fn: "cleanSet", input: input === undefined ? null : input, out: cleanSet(input) ?? null });

  const pointers: Array<string | undefined> = [
    JSON.stringify({ ...set(), previous: null }), JSON.stringify({ ...set(), previous: set("1.1.0"), trial: { tries: 2, at: "2026-12-01T00:00:00Z" } }), JSON.stringify(set()), JSON.stringify({ ...set(), previous: { format: 3 } }),
    JSON.stringify({ ...set(), previous: 0 }), JSON.stringify({ ...set(), trial: { tries: 1.5, at: "x" } }), JSON.stringify({ ...set(), trial: { tries: 0 } }), JSON.stringify({ ...set(), trial: { tries: "3", at: "x" } }),
    JSON.stringify({ ...set(), trial: { tries: 4, at: 12.50 } }), JSON.stringify({ ...set(), trial: { tries: 5, at: null } }), JSON.stringify({ ...set(), trial: { tries: 6, at: [1, null, "ב"] } }), JSON.stringify({ ...set(), trial: { tries: 7, at: { a: 1 } } }),
    JSON.stringify({ ...set(), trial: { tries: 9007199254740992, at: "big" } }), JSON.stringify({ ...set(), trial: { tries: -3, at: "neg" } }), JSON.stringify({ ...set(), trial: "yes" }), JSON.stringify({ ...set(), trial: 1 }),
    "", "not json", "null", "[]", '"text"', JSON.stringify({ format: 1 }), JSON.stringify({ ...set(), previous: set("1.1.0"), trial: { tries: 1, at: "שלום" } }), undefined,
  ];
  for (const text of pointers) {
    const out = await tmp(async (dir) => {
      if (text !== undefined) await put(dir, { "parts/active.json": text });
      return (await readPointer(dir)) ?? null;
    });
    cases.push({ fn: "readPointer", text: text ?? null, out });
  }

  const written: PartsPointer[] = [
    { ...set(), previous: null } as PartsPointer, { ...set(), previous: set("1.1.0"), trial: { tries: 0, at: "2026-12-01T00:00:00Z" } } as PartsPointer, { ...set("3.0.1"), previous: null, trial: { tries: 3, at: "זמן" } } as PartsPointer,
  ];
  for (const pointer of written) {
    const out = await tmp(async (dir) => {
      await writePointer(dir, pointer);
      return await snapshot(dir);
    });
    cases.push({ fn: "writePointer", pointer, out });
  }
  // Writing over an old pointer leaves only the new one.
  await tmp(async (dir) => {
    await put(dir, { "parts/active.json": "old" });
    await writePointer(dir, written[0]!);
    cases.push({ fn: "writePointer", pointer: written[0], before: "old", out: await snapshot(dir) });
  });

  const pruneCases: Array<{ pointer: string | null; files: Record<string, string> }> = [
    { pointer: null, files: {} },
    { pointer: null, files: { "core-aaaaaaaaaaaa/a.js": "1", "ui-bbbbbbbbbbbb/i.html": "2", "staging-core-x-1-2/f": "3", "downloads/z.zip": "4", "last.json": "{}", "other/f": "5" } },
    {
      pointer: JSON.stringify({ ...set(), previous: set("1.1.0") }),
      files: { [`${part("core").dir}/a.js`]: "1", [`${part("ui", SHA2).dir}/i.html`]: "2", "core-ffffffffffff/old.js": "3", "ui-eeeeeeeeeeee/old.html": "4", "staging-ui-q/f": "5", "downloads/x.zip": "6", "last.json": "{}", "תיקייה/קובץ.txt": "ז" },
    },
    { pointer: JSON.stringify({ ...set(), previous: { ...set("1.1.0"), parts: { core: part("core", "b".repeat(64)), ui: part("ui", "c".repeat(64)) } } }), files: { [`${part("core").dir}/a`]: "1", [`${part("core", "b".repeat(64)).dir}/a`]: "2", [`${part("ui", "c".repeat(64)).dir}/a`]: "3", "core-123456789abc/a": "4" } },
    { pointer: "garbage", files: { "core-aaaaaaaaaaaa/a": "1", "staging-1/a": "2" } },
    { pointer: null, files: { "core-aaaaaaaaaaaaa/a": "1", "Core-aaaaaaaaaaaa/a": "2", "staging/a": "3", "downloads2/a": "4" } },
  ];
  for (const c of pruneCases) {
    const out = await tmp(async (dir) => {
      await put(join(dir, "parts"), c.files);
      if (c.pointer !== null) await put(dir, { "parts/active.json": c.pointer });
      const gone = (await pruneParts(dir)).sort();
      return { gone, left: await snapshot(dir) };
    });
    cases.push({ fn: "pruneParts", pointer: c.pointer, files: c.files, out });
  }
  // No parts folder at all.
  cases.push({ fn: "pruneParts", pointer: null, files: null, out: await tmp(async (dir) => ({ gone: await pruneParts(dir), left: await snapshot(dir) })) });

  const unpacks: Array<{ name: "core" | "ui"; file: string; sha: string; zip: Uint8Array | null; before?: Record<string, string> }> = [
    { name: "core", file: "core-1.2.0.zip", sha: SHA, zip: zipOf({ "packages/core/dist/index.js": "export const v = 1;", "packages/shared/dist/index.js": "export {};" }) },
    { name: "ui", file: "ui-1.2.0.zip", sha: SHA2, zip: zipOf({ "index.html": "<p>שלום</p>", "assets/app.js": "1" }) },
    { name: "ui", file: "ui-1.2.0.zip", sha: SHA2, zip: zipOf({ "index.html": "new" }), before: { [`parts/${partDir("ui", SHA2)}/.complete`]: SHA2, [`parts/${partDir("ui", SHA2)}/index.html`]: "kept" } },
    { name: "ui", file: "ui-1.2.0.zip", sha: SHA2, zip: zipOf({ "index.html": "new" }), before: { [`parts/${partDir("ui", SHA2)}/half.txt`]: "half" } },
    { name: "core", file: "core-empty.zip", sha: SHA, zip: zipSync({}) },
    { name: "core", file: "core-bad.zip", sha: SHA, zip: strToU8("this is not a zip, בכלל לא") },
    { name: "core", file: "core-none.zip", sha: SHA, zip: new Uint8Array(0) },
    { name: "core", file: "קובץ.zip", sha: "שלום", zip: zipOf({ "a.txt": "x" }) },
  ];
  for (const u of unpacks) {
    const out = await tmp(async (dir) => {
      if (u.before) await put(dir, u.before);
      const manifestPart = { name: u.name, file: u.file, sha256: u.sha, size: u.zip?.length ?? 0 };
      let result: { ok: string } | { error: string };
      try {
        result = { ok: await unpackPart(dir, manifestPart, u.zip!) };
      } catch (err) {
        result = { error: (err as Error).message };
      }
      return { result, files: await snapshot(dir) };
    });
    cases.push({ fn: "unpackPart", name: u.name, file: u.file, sha: u.sha, zip: u.zip ? hex(u.zip) : "", before: u.before ?? null, out });
  }

  const updaters: Array<{ shell: string; active: string | null; last: string | null; repo?: string }> = [
    { shell: "1.1.0", active: null, last: null },
    { shell: "1.1.0", active: "1.2.0", last: JSON.stringify({ version: "1.2.0", parts: ["ui"], bytes: 10, at: "2026-12-07T00:00:00Z", ok: true, pending: true }) },
    { shell: "1.1.0", active: null, last: JSON.stringify({ version: "1.2.0", parts: ["ui"], bytes: 10, at: "2026-12-07T00:00:00Z", ok: true, pending: true }) },
    { shell: "1.3.0", active: "1.2.0", last: JSON.stringify({ version: "1.2.0", parts: ["core", "ui"], bytes: 1e3, at: "x", ok: true, pending: true }) },
    { shell: "1.1.0", active: "1.2.0", last: JSON.stringify({ version: "1.0.0", parts: ["ui"], bytes: 1.50, at: "2026-12-07", ok: false }) },
    { shell: "1.1.0", active: "v1.2.0", last: JSON.stringify({ version: "1.2.0", pending: 1 }) },
    { shell: "1.1.0", active: "1.2.0-beta", last: JSON.stringify({ version: "1.2.0", pending: "yes", at: "בוקר טוב", parts: [], bytes: 0 }) },
    { shell: "1.1.0", active: null, last: JSON.stringify({ version: 12, parts: [] }) },
    { shell: "1.1.0", active: null, last: JSON.stringify({ parts: [] }) },
    { shell: "1.1.0", active: null, last: "null" },
    { shell: "1.1.0", active: null, last: "[]" },
    // A file that is not JSON makes the TypeScript load() reject (its parse sits in the success callback of .then): not a case.
    { shell: "1.1.0", active: null, last: JSON.stringify({ version: "1.1.0", parts: { a: 1.0 }, bytes: null, at: ["x"], ok: "maybe", pending: 0 }) },
    { shell: "", active: "1.0.0", last: null, repo: "o/r" },
    { shell: "1.1.0", active: "abc", last: null, repo: "ארגון/מאגר" },
  ];
  for (const u of updaters) {
    const out = await tmp(async (dir) => {
      if (u.last !== null) await put(dir, { "parts/last.json": u.last });
      const up = new PartsUpdater({ dataDir: dir, repo: u.repo ?? "o/r", keys: [], shellVersion: u.shell, active: u.active === null ? undefined : { version: u.active, hashes: {} } });
      const before = up.state();
      await up.load();
      // The prune after a good start runs in the background.
      await new Promise((r) => setTimeout(r, 100));
      return { before, after: up.state(), files: await snapshot(dir), base: (up as unknown as { base: string }).base };
    });
    cases.push({ fn: "updater", shell: u.shell, active: u.active, last: u.last, repo: u.repo ?? "o/r", out });
  }
  return JSON.parse(JSON.stringify(cases)) as unknown[];
}

test("parts-update identity: the cases the Rust port must reproduce", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("parts_update", cases);
  const golden = readGolden("parts_update") as unknown[];
  assert.equal(golden.length, cases.length);
  golden.forEach((g, i) => assert.equal(JSON.stringify(g), JSON.stringify(cases[i]), `case ${i}`));
});
