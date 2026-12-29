import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkDevArtifacts, fsProbe, type GitState, type ProjectProbe } from "./disk-dev-projects.js";
import { diskEnv, recommend, type DiskRec } from "./disk-rules.js";
import type { DiskIndex, IndexNode } from "./disk-index.js";

const E = diskEnv("win32", { SystemDrive: "C:", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", SystemRoot: "C:\\Windows" }, "C:\\Users\\me", "C:\\Users\\me\\AppData\\Local\\Temp");
const MB = 1024 ** 2;
const n = (name: string, b: number, k?: IndexNode[]): IndexNode => ({ n: name, b, c: 1, ...(k ? { k } : {}) });

const tree = n("C:\\", 900 * MB, [
  n("Users", 900 * MB, [n("me", 900 * MB, [
    n("Game", 300 * MB, [n("Intermediate", 100 * MB), n("Saved", 100 * MB, [n("Logs", 50 * MB), n("SaveGames", 50 * MB)])]),
    n("web", 200 * MB, [n("node_modules", 200 * MB)]),
    n("rs", 150 * MB, [n("target", 150 * MB)]),
    n("misc", 250 * MB, [n("target", 100 * MB), n("Intermediate", 150 * MB)]),
  ])]),
]);
const idx: DiskIndex = { at: "", ms: 1, root: "C:\\", engine: "walker", entries: 1, partial: false, tree };

const probe = (files: Record<string, string[]>, git: Record<string, GitState> = {}): ProjectProbe => ({
  list: async (d) => files[d.toLowerCase()] ?? [],
  git: async (d) => git[d.toLowerCase()] ?? "none",
});

test("a dev artifact is offered only next to its project; a dirty repo holds it back; the rest passes", async () => {
  const recs = recommend(idx, E);
  assert.ok(recs.some((r) => r.ruleId === "cargo-target" && r.path.includes("misc")), "candidates come from the pure rules");
  const p = probe(
    { "c:\\users\\me\\game": ["Game.uproject", "Content"], "c:\\users\\me\\web": ["package.json"], "c:\\users\\me\\rs": ["Cargo.toml"] },
    { "c:\\users\\me\\web": "dirty", "c:\\users\\me\\game": "clean" },
  );
  const r = await checkDevArtifacts(recs, p, E);
  const got = r.recs.map((x) => [x.ruleId, x.path.split("\\").slice(-2).join("/"), x.project?.git]).sort();
  assert.deepEqual(got, [["cargo-target", "rs/target", "none"], ["unreal-intermediate", "Game/Intermediate", "clean"], ["unreal-saved-junk", "Saved/Logs", "clean"]]);
  assert.deepEqual(r.withheld.map((w) => [w.ruleId, w.reason]), [["node-modules", "dirty"]]);
  assert.equal(r.recs.find((x) => x.ruleId === "cargo-target")?.project?.marker, "cargo.toml");
});

test("other recommendations pass untouched, a failing probe means unknown (not offered)", async () => {
  const other = { id: "user-temp:x", ruleId: "user-temp", path: "C:\\t", kind: "dir", bytes: 1, risk: "safe", action: "clean", admin: false, he: "a", en: "b" } as DiskRec;
  const dev = recommend(idx, E).find((x) => x.ruleId === "node-modules")!;
  const bad: ProjectProbe = { list: async () => ["package.json"], git: async () => Promise.reject(new Error("x")) };
  const r = await checkDevArtifacts([other, dev], bad, E);
  assert.deepEqual(r.recs, [other]);
});

test("a Unity Library is offered only next to Assets and ProjectSettings; another folder of that name is left alone", async () => {
  const lib = (name: string, part: string) => n(name, 200 * MB, [n("Library", 200 * MB, [n(part, 200 * MB)])]);
  const t = n("C:\\", 800 * MB, [lib("unity", "PackageCache"), lib("notunity", "Artifacts"), lib("mail", "Messages")]);
  const recs = recommend({ ...idx, tree: t }, E);
  assert.deepEqual(recs.map((x) => x.ruleId), ["unity-library", "unity-library"]);
  const p = probe({ "c:\\unity": ["Assets", "ProjectSettings", "Library"], "c:\\notunity": ["Assets", "Library"] });
  const r = await checkDevArtifacts(recs, p, E);
  assert.deepEqual(r.recs.map((x) => [x.path, x.risk, x.action]), [["C:\\unity\\Library", "check", "quarantine"]]);
});

test("the real probe says clean or none only when it knows; an error is never either", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-devgit-"));
  const plain = join(root, "plain");
  const broken = join(root, "broken", "sub");
  await mkdir(plain, { recursive: true });
  await mkdir(broken, { recursive: true });
  // A `.git` git cannot read: it exits 128, the same code as for "no repository".
  await writeFile(join(root, "broken", ".git"), "not a repository file\n");
  const { git } = fsProbe();
  assert.equal(await git(plain), "none");
  assert.equal(await git(broken), "unknown");
  const path = process.env.PATH;
  process.env.PATH = "";
  try {
    // git cannot run: only the folder with no `.git` anywhere above it is certain.
    assert.equal(await git(plain), "none");
    assert.equal(await git(broken), "unknown");
  } finally {
    process.env.PATH = path;
  }
});
