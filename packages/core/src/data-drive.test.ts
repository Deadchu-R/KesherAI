import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { checkpointsDirFor, finishMoves, initDataLayout, layoutFor, moveBulkyData, pickDataDrive, planMove, resolveLayout } from "./data-drive.js";
import type { LocalDrive } from "./drives.js";

const GB = 1024 ** 3;
const d = (id: string, free: number, o: Partial<LocalDrive> = {}): LocalDrive => ({ id, root: `${id}\\`, kind: "fixed", totalBytes: 1000 * GB, freeBytes: free * GB, ...o });
const C = d("C:", 50, { system: true });

test("auto picks the non-system fixed drive with the most free space over 100 GB (Windows)", () => {
  const p = pickDataDrive([C, d("D:", 300), d("E:", 800), d("F:", 900, { kind: "removable" }), d("Z:", 900, { kind: "network" })], "auto", "win32");
  assert.equal(p.drive?.id, "E:");
  assert.equal(p.why, "auto");
});

test("auto falls back to the system drive when no other drive has over 100 GB", () => {
  const p = pickDataDrive([C, d("D:", 100), d("E:", 20)], "auto", "win32");
  assert.equal(p.drive?.id, "C:");
  assert.equal(p.why, "system");
});

test("auto is Windows only; a chosen drive wins; removable drives are never chosen", () => {
  assert.equal(pickDataDrive([C, d("E:", 800)], "auto", "linux").drive?.id, "C:");
  assert.equal(pickDataDrive([C, d("D:", 300), d("E:", 800)], "d:", "win32").drive?.id, "D:");
  assert.equal(pickDataDrive([C, d("F:", 800, { kind: "removable" })], "F:", "win32").drive?.id, "C:");
  assert.equal(pickDataDrive([C, d("E:", 800)], "system", "win32").drive?.id, "C:");
  assert.equal(pickDataDrive([], "auto", "win32").why, "none");
});

test("layout: another drive gets KesherAI-data at its root; the system drive stays inside the data folder", () => {
  const e = resolveLayout({ drive: d("E:", 800), why: "auto" }, "/home/x/.kesher");
  assert.equal(e.root, join("E:\\", "KesherAI-data"));
  assert.equal(e.onSystemDrive, false);
  const s = resolveLayout({ drive: C, why: "system" }, "/home/x/.kesher");
  assert.equal(s.root, join("/home/x/.kesher", "KesherAI-data"));
  assert.equal(s.onSystemDrive, true);
});

test("initDataLayout points TMP/TEMP/TMPDIR at the data temp, only off the system drive", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-test-dd-"));
  try {
    const env: NodeJS.ProcessEnv = {};
    const drive: LocalDrive = { id: "/mnt/e", root, kind: "fixed", totalBytes: 1, freeBytes: 1 };
    const l = await initDataLayout(join(root, "app"), "/mnt/e", [drive, { ...C, id: "/", root: "/", system: true }], env);
    assert.equal(l.onSystemDrive, false);
    assert.equal(env.TMP, join(root, "KesherAI-data", "tmp"));
    assert.equal(env.TMPDIR, env.TEMP);
    const env2: NodeJS.ProcessEnv = {};
    await initDataLayout(join(root, "app"), "system", [{ ...C, id: "/", root: "/", system: true }], env2);
    assert.equal(env2.TMP, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("checkpoints stay where they are until moved; new installs use the data drive", async () => {
  const app = await mkdtemp(join(tmpdir(), "kesher-test-dd-"));
  try {
    const l = layoutFor(join(app, "E", "KesherAI-data"), "E:", false);
    assert.equal(checkpointsDirFor(l, app), l.checkpoints);
    await mkdir(join(app, "checkpoints"));
    await writeFile(join(app, "checkpoints", "a"), "x");
    assert.equal(checkpointsDirFor(l, app), join(app, "checkpoints"));
    assert.equal(checkpointsDirFor(l, app, ["checkpoints"]), l.checkpoints);
    assert.equal(checkpointsDirFor({ ...l, onSystemDrive: true }, app, ["checkpoints"]), join(app, "checkpoints"));
  } finally {
    await rm(app, { recursive: true, force: true });
  }
});

test("moveBulkyData copies, resumes, never touches models, and finishMoves removes the old copy", async () => {
  const app = await mkdtemp(join(tmpdir(), "kesher-test-dd-"));
  try {
    const l = layoutFor(join(app, "E", "KesherAI-data"), "E:", false);
    await mkdir(join(app, "checkpoints", "sub"), { recursive: true });
    await mkdir(join(app, "models"));
    await writeFile(join(app, "checkpoints", "sub", "f.bin"), "hello");
    await writeFile(join(app, "models", "m.gguf"), "model");
    assert.deepEqual((await planMove(app)).folders, ["checkpoints"]);
    // a half-done earlier move: same-size file already there is skipped, not an error
    await mkdir(join(l.root, "checkpoints", "sub"), { recursive: true });
    await writeFile(join(l.root, "checkpoints", "sub", "f.bin"), "hello");
    const seen: number[] = [];
    assert.deepEqual(await moveBulkyData(app, l, (n) => seen.push(n)), ["checkpoints"]);
    assert.equal(seen.at(-1), 5);
    assert.equal(await readFile(join(l.root, "checkpoints", "sub", "f.bin"), "utf8"), "hello");
    assert.deepEqual((await planMove(app)).folders, []);
    assert.ok(await stat(join(app, "checkpoints")).catch(() => undefined), "old copy stays until the next start");
    assert.equal(await finishMoves(app, l), 5);
    assert.equal(await stat(join(app, "checkpoints")).catch(() => undefined), undefined);
    assert.ok(await stat(join(app, "models", "m.gguf")));
    await assert.rejects(moveBulkyData(app, { ...l, onSystemDrive: true }));
  } finally {
    await rm(app, { recursive: true, force: true });
  }
});

test("the leak helper flags only new KesherAI-looking names outside kesher-test-*", async () => {
  const m = (await import(pathToFileURL(join(process.cwd(), "tools", "temp-leaks.mjs")).href)) as { leakedNames: (a: string[], b: string[]) => string[] };
  assert.deepEqual(m.leakedNames(["a"], ["a", "kesher-x", "kesher-test-1-abc", "worker-AmIstX", "npm-1", "KesherAI-Setup-0.6.1.exe"]), ["KesherAI-Setup-0.6.1.exe", "kesher-x", "worker-AmIstX"]);
});
