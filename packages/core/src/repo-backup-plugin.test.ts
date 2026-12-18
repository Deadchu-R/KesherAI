// The Repo backups side app (plugins/repo-backup/app.mjs): it has no build step and nothing from the core, so its
// check lives here. Backs up this repo into a temp folder three times with keep=2, proves the newest snapshot restores
// (clone + git fsck), round-trips an encrypted token and checks the schedule rule.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

type Lib = {
  slugOf(name: string, url: string): string;
  toPrune(files: string[], keep: number): string[];
  isDue(cfg: { everyHours: number; paused: boolean }, lastAt: number | undefined, now: number): boolean;
  backupRepo(repo: { slug: string; url: string }, o: { target: string; keep: number; now?: Date }): Promise<{ file: string; bytes: number; pruned: string[] }>;
  checkRestore(file: string, tmpRoot: string): Promise<{ refs: number; commit: string }>;
  tokenBox(dir: string): { set(id: string, token: string): Promise<void>; get(id: string): Promise<string | undefined> };
};
const lib = () => import(pathToFileURL(join(root, "plugins/repo-backup/app.mjs")).href) as Promise<Lib>;

test("repo-backup: names, retention and the schedule rule", async () => {
  const b = await lib();
  assert.equal(b.slugOf("", "https://github.com/someone/My.Repo.git"), "my.repo");
  assert.equal(b.slugOf("Kesher AI", "x"), "kesher-ai");
  assert.deepEqual(b.toPrune(["a-1.bundle", "a-3.bundle", "a-2.bundle", "x.txt"], 2), ["a-1.bundle"]);
  assert.deepEqual(b.toPrune(["a-1.bundle"], 0), []);
  assert.equal(b.isDue({ everyHours: 24, paused: false }, undefined, 1), true);
  assert.equal(b.isDue({ everyHours: 24, paused: true }, undefined, 1), false);
  assert.equal(b.isDue({ everyHours: 24, paused: false }, 0, 3600_000), false);
  assert.equal(b.isDue({ everyHours: 24, paused: false }, 0, 24 * 3600_000), true);
});

test("repo-backup: tokens are stored encrypted and come back", async () => {
  const b = await lib();
  const dir = mkdtempSync(join(tmpdir(), "repo-backup-tokens-"));
  try {
    const box = b.tokenBox(dir);
    await box.set("r", "not-a-real-token");
    assert.ok(!readFileSync(join(dir, "tokens.json"), "utf8").includes("not-a-real-token"));
    assert.equal(await box.get("r"), "not-a-real-token");
    await box.set("r", "");
    assert.equal(await box.get("r"), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("repo-backup: backs up this repo, keeps N snapshots, and the newest restores", { timeout: 600_000 }, async () => {
  const b = await lib();
  const target = mkdtempSync(join(tmpdir(), "repo-backup-check-"));
  try {
    const repo = { slug: "kesherai", url: root };
    const t = Date.parse("2026-12-18T10:00:00Z");
    for (let i = 0; i < 3; i++) await b.backupRepo(repo, { target, keep: 2, now: new Date(t + i * 1000) });
    const snaps = readdirSync(join(target, "kesherai", "snapshots")).sort();
    assert.deepEqual(snaps, ["kesherai-20261218-100001.bundle", "kesherai-20261218-100002.bundle"]);
    const r = await b.checkRestore(join(target, "kesherai", "snapshots", snaps[1]), target);
    assert.ok(r.refs > 0);
    assert.ok(r.commit.length > 0);
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
});
