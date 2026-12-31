import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { tidyCheckpointsIfDue } from "./checkpoint-tidy.js";
import { Checkpoints } from "./checkpoints.js";
import { setWorktreesRoot, worktreeFolder, worktreeName } from "./session-worktrees.js";
// @ts-expect-error plain JavaScript without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 0, 20, 12, 34, 56);
const at = (days: number) => new Date(NOW - days * DAY).toISOString();
const cp = (id: string, days: number | string, store?: string) => ({ id, label: "שמירה", at: typeof days === "string" ? days : at(days), files: 1, ...(store ? { store } : {}) });
const conv = (list: unknown[]) => JSON.stringify({ workspace: "w", list });

/** A made-up checkpoints folder: file contents by relative path, and ages (days) of legacy markers. */
interface Folder {
  files: Record<string, string>;
  ages?: Record<string, number>;
}

async function build(folder: Folder) {
  const dir = await mkdtemp(join(tmpdir(), "kesher-upkeep-"));
  for (const [name, text] of Object.entries(folder.files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  for (const [name, days] of Object.entries(folder.ages ?? {})) await utimes(join(dir, name), (NOW - days * DAY) / 1000, (NOW - days * DAY) / 1000);
  return dir;
}

async function tree(dir: string, under = ""): Promise<Array<[string, string]>> {
  const out: Array<[string, string]> = [];
  for (const d of (await readdir(join(dir, under), { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const name = under ? `${under}/${d.name}` : d.name;
    if (d.isDirectory()) out.push(...(await tree(dir, name)));
    else out.push([name, await readFile(join(dir, name), "utf8")]);
  }
  return out;
}

const big = (n: number) => "x".repeat(n);
const folders: Array<{ folder: Folder; retentionDays: number; maxBytes: number; live?: string[]; repack: boolean }> = [
  { folder: { files: {} }, retentionDays: 7, maxBytes: 1e9, repack: true },
  { folder: { files: { "conv/a.json": conv([cp("1", 9, "s1"), cp("2", 1, "s1")]), "conv/b.json": conv([cp("3", 30, "s2")]), "shared/s1.git/HEAD": "h", "shared/s1.git/index-a": "i", "shared/s1.git/index-gone": "i", "shared/s2.git/HEAD": "h" } }, retentionDays: 7, maxBytes: 1e9, repack: true },
  { folder: { files: { "conv/a.json": conv([cp("1", 1, "s1")]), "conv/a-g0123456789.json": conv([cp("2", 1, "s1")]), "conv/dead.json": conv([cp("3", 1)]), "shared/s1.git/HEAD": "h", "old.git/kesher-checkpoints.json": "[]", "gone.git/kesher-checkpoints.json": "[]", "a.git/kesher-checkpoints.json": "[]" }, ages: { "old.git/kesher-checkpoints.json": 8, "gone.git/kesher-checkpoints.json": 1, "a.git/kesher-checkpoints.json": 1 } }, retentionDays: 7, maxBytes: 1e9, live: ["a", "old"], repack: true },
  { folder: { files: { "conv/a.json": conv([cp("1", "not a date"), cp("2", 7), cp("3", 0)]) } }, retentionDays: 7, maxBytes: 1e9, repack: true },
  { folder: { files: { "conv/a.json": conv([cp("1", 6), cp("2", 4), cp("3", 2)]), "conv/b.json": conv([cp("4", 5), cp("5", 3)]), "x.git/kesher-checkpoints.json": big(4000) }, ages: { "x.git/kesher-checkpoints.json": 6.5 } }, retentionDays: 7, maxBytes: 100, repack: true },
  { folder: { files: { "conv/a.json": conv([cp("1", 6), cp("2", 4)]), "x.git/kesher-checkpoints.json": big(4000) }, ages: { "x.git/kesher-checkpoints.json": 1 } }, retentionDays: 7, maxBytes: 100, repack: false },
  { folder: { files: { "conv/a.json": conv([]) } }, retentionDays: 0, maxBytes: 0, live: [], repack: true },
];

async function cases() {
  const out: unknown[] = [];
  for (const c of folders) {
    const dir = await build(c.folder);
    const store = new Checkpoints(dir, { now: () => NOW, retentionDays: () => c.retentionDays, maxBytes: () => c.maxBytes });
    const before = await store.usage();
    const result = await store.cleanup(c.live ? () => c.live! : undefined, () => c.repack);
    out.push({ kind: "cleanup", ...c, now: NOW, before, result, after: await store.usage(), tree: await tree(dir) });
    await rm(dir, { recursive: true, force: true });
  }

  const random = Math.random;
  for (const [text, now, value] of [["Fix the Login bug!", NOW, 0.5], ["", 0, 0], ["שלום עולם", NOW, 0.999999], ["Ünïcode ﬁx ① ½ Ｗｉｄｅ", NOW, 0.123456], ["--a  very long name that goes on and on and on--", NOW, 0.0625]] as const) {
    Math.random = () => value;
    const name = worktreeName(text, new Date(now));
    Math.random = random;
    out.push({ kind: "name", text, now, suffix: name.slice(-4), name });
  }
  for (const root of [null, "/trees"]) {
    setWorktreesRoot(root ?? undefined);
    out.push({ kind: "folder", repo: "/home/me/פרויקט", name: "fix-1", root, path: worktreeFolder("/home/me/פרויקט", "fix-1").replace(/\\/g, "/") });
  }
  setWorktreesRoot(undefined);

  const stamps = [null, "", "abc", " 12 ", "0x10", "1e3", String(NOW), String(NOW - DAY), String(NOW - DAY + 1), String(NOW + 1), "Infinity", "-Infinity", "1_000", "5."];
  for (const paused of [false, true]) {
    for (const text of paused ? [null] : stamps) {
      const dir = await mkdtemp(join(tmpdir(), "kesher-upkeep-"));
      const stamp = join(dir, "stamp");
      if (text !== null) await writeFile(stamp, text);
      let runs = 0;
      const ran = await tidyCheckpointsIfDue({ stamp, settings: () => ({ paused }), now: () => NOW, cleanup: async () => void runs++ });
      out.push({ kind: "tidy", stamp: text, paused, now: NOW, ran, after: await readFile(stamp, "utf8").catch(() => null) });
      assert.equal(runs, ran ? 1 : 0);
      await rm(dir, { recursive: true, force: true });
    }
  }

  const free = [null, 5, 5, 10, 9, -1];
  let told = 0;
  let next = 0;
  const low = new Checkpoints(join(tmpdir(), "unused"), {
    minFreeBytes: 10,
    onLowSpace: () => told++,
    freeBytes: async () => {
      const value = free[next++];
      if (value === null) throw new Error("unavailable");
      return value!;
    },
  }) as unknown as { lowSpace(): Promise<boolean> };
  const steps = [];
  for (const value of free) steps.push({ free: value, low: await low.lowSpace(), told });
  out.push({ kind: "low", min: 10, steps });
  return out;
}

test("checkpoint upkeep matches its golden cases", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("checkpoint_upkeep", made);
  assert.deepEqual((readGolden("checkpoint_upkeep") as unknown[]).map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
