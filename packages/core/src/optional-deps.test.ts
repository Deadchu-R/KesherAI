import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { DownloadManager } from "@kesher/downloads";
import { OPTIONAL_DEPS, depIdOf } from "./optional-deps.js";
import { OPTIONAL_LOCK, LEAN_EXCLUDES, type LockRoot } from "./optional-deps-lock.js";
import { DepInstaller, fitsHost, matchesIntegrity, planOf, tarballUrl, type Host } from "./dep-install.js";
import { getDepsDir, installedDep, setDepsDir } from "./dep-store.js";
import { lazyImport, lazyRequire, MissingDependencyError } from "./lazy-deps.js";
import { INSTALLABLES } from "./installables.js";

const root = join(import.meta.dirname, "../../..");
const libUrl = pathToFileURL(join(root, "scripts/optional-deps-lib.mjs")).href;

test("the optional packages listed here are exactly the optionalDependencies of core and agent, each with an installable", () => {
  const names = (p: string) => Object.keys((JSON.parse(readFileSync(join(root, p), "utf8")) as { optionalDependencies?: object }).optionalDependencies ?? {});
  const declared = [...names("packages/core/package.json"), ...names("packages/agent/package.json")];
  assert.deepEqual([...new Set(declared)].sort(), OPTIONAL_DEPS.map((d) => d.pkg).sort());
  for (const d of OPTIONAL_DEPS) assert.ok(INSTALLABLES.some((i) => i.id === d.id && i.folder === "deps" && i.he && i.en), d.id);
  assert.equal(depIdOf("docx"), "dep-docx");
  assert.equal(depIdOf("express"), undefined);
});

test("the generated lock matches pnpm-lock.yaml (run pnpm gen:optional-deps when this fails)", async () => {
  const lib = (await import(libUrl)) as { buildOptionalLock: (t: string) => { roots: Array<{ pkg: string; version: string; files: Array<Record<string, unknown>> }>; excludes: string[] } }; // flake-scan-ok: file URL
  const built = lib.buildOptionalLock(readFileSync(join(root, "pnpm-lock.yaml"), "utf8"));
  const strip = (r: { pkg: string; version: string; files: Array<Record<string, unknown>> }) => ({ pkg: r.pkg, version: r.version, files: r.files.map(({ bytes: _b, ...f }) => f) });
  assert.deepEqual(OPTIONAL_LOCK.map(strip), built.roots.map(strip));
  assert.deepEqual([...LEAN_EXCLUDES], built.excludes);
  assert.deepEqual(JSON.parse(readFileSync(join(root, "apps/desktop/lean-excludes.json"), "utf8")), built.excludes.map((n) => `!**/node_modules/${n}/**`));
  for (const r of OPTIONAL_LOCK) {
    assert.equal(r.files[0]!.name, r.pkg, "the package itself comes first");
    for (const f of r.files) {
      assert.match(f.integrity, /^sha512-/, f.name);
      assert.ok(f.bytes > 0, `${f.name} has a size`);
      assert.ok(!f.name.startsWith("@types/"));
    }
  }
});

test("a package's plan holds only what fits the system, and its size is the sum of those", () => {
  const win: Host = { os: "win32", cpu: "x64", libc: "" };
  const linuxMusl: Host = { os: "linux", cpu: "arm64", libc: "musl" };
  const winNames = planOf("sharp", win).files.map((f) => f.name);
  assert.ok(winNames.includes("@img/sharp-win32-x64") && !winNames.includes("@img/sharp-linux-x64") && !winNames.includes("@img/sharp-darwin-arm64"));
  const muslNames = planOf("sharp", linuxMusl).files.map((f) => f.name);
  assert.ok(muslNames.includes("@img/sharp-linuxmusl-arm64") && !muslNames.some((n) => n.includes("linux-arm64")));
  const plan = planOf("ts-fsrs", win);
  assert.equal(plan.bytes, plan.files.reduce((n, f) => n + f.bytes, 0));
  assert.ok(plan.bytes > 0);
  assert.equal(fitsHost({}, win), true);
  assert.equal(fitsHost({ os: ["linux"] }, win), false);
  assert.equal(tarballUrl({ name: "@img/sharp-win32-x64", version: "0.35.5" }), "https://registry.npmjs.org/@img/sharp-win32-x64/-/sharp-win32-x64-0.35.5.tgz");
});

/** A made-up package as an npm tarball (`package/…`), with its integrity. */
async function fakeTarball(dir: string, name: string, files: Record<string, string>): Promise<{ tgz: string; integrity: string; bytes: number }> {
  const src = join(dir, `src-${name}`);
  await mkdir(join(src, "package"), { recursive: true });
  for (const [f, text] of Object.entries(files)) await writeFile(join(src, "package", f), text);
  const tgz = join(dir, `${name}.tgz`);
  // The archive by its bare name, in its own folder: GNU tar (Git for Windows) reads "C:\\…" as a remote host.
  const r = spawnSync("tar", ["-czf", `${name}.tgz`, "-C", src, "package"], { cwd: dir });
  assert.equal(r.status, 0, String(r.stderr));
  const data = await readFile(tgz);
  return { tgz, integrity: `sha512-${createHash("sha512").update(data).digest("base64")}`, bytes: data.length };
}

/** A download manager that "downloads" by copying the prepared tarball for the URL's file name. */
function fakeDownloads(sources: Map<string, string>): DownloadManager {
  const dm = new EventEmitter() as unknown as DownloadManager & EventEmitter;
  let n = 0;
  Object.assign(dm, {
    enqueue: (req: { url: string; dest: string }) => {
      const id = `j${++n}`;
      const from = sources.get(req.url);
      setTimeout(() => {
        void (async () => {
          if (!from) return void dm.emit("update", { id, status: "failed", error: "404" });
          await mkdir(join(req.dest, ".."), { recursive: true });
          await cp(from, req.dest);
          dm.emit("update", { id, status: "done" });
        })();
      }, 0);
      return { id };
    },
    get: () => ({ received: 0 }),
  });
  return dm;
}

test("installing downloads each tarball, checks it, unpacks it into the package's own folder and marks it installed; then lazyImport finds it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-dep-"));
  const before = getDepsDir();
  try {
    const main = await fakeTarball(dir, "kesher-fake-main", { "package.json": JSON.stringify({ name: "kesher-fake-main", version: "1.0.0", type: "module", exports: { ".": { import: "./index.js" } } }), "index.js": 'import { two } from "kesher-fake-dep"; export const answer = two + 40;' });
  const dep = await fakeTarball(dir, "kesher-fake-dep", { "package.json": JSON.stringify({ name: "kesher-fake-dep", version: "2.0.0", type: "module", exports: "./index.js" }), "index.js": "export const two = 2;" });
    const lock: LockRoot[] = [{ pkg: "kesher-fake-main", version: "1.0.0", files: [
      { path: "node_modules/kesher-fake-main", name: "kesher-fake-main", version: "1.0.0", integrity: main.integrity, bytes: main.bytes },
      { path: "node_modules/kesher-fake-dep", name: "kesher-fake-dep", version: "2.0.0", integrity: dep.integrity, bytes: dep.bytes },
      { path: "node_modules/kesher-fake-other-os", name: "kesher-fake-other-os", version: "1.0.0", integrity: "sha512-x", bytes: 1, os: ["plan9"] },
    ] }];
    const sources = new Map([[tarballUrl({ name: "kesher-fake-main", version: "1.0.0" }), main.tgz], [tarballUrl({ name: "kesher-fake-dep", version: "2.0.0" }), dep.tgz]]);
    setDepsDir(join(dir, "deps"));
    const installer = new DepInstaller(fakeDownloads(sources), { os: "linux", cpu: "x64", libc: "glibc" }, lock);
    assert.equal(installedDep("kesher-fake-main"), false);
    await assert.rejects(lazyImport("kesher-fake-main", "Fake", "מזויף"), MissingDependencyError);
    await Promise.all([installer.install("kesher-fake-main"), installer.install("kesher-fake-main")]);
    assert.equal(installer.state("kesher-fake-main"), undefined, "no state left after a good install");
    assert.equal(installedDep("kesher-fake-main"), true);
    assert.equal(await installer.installedVersion("kesher-fake-main"), "1.0.0");
    assert.deepEqual((await readdir(join(dir, "deps"))).sort(), ["kesher-fake-main"], "no half-built folder is left");
    const mod = await lazyImport<{ answer: number }>("kesher-fake-main", "Fake");
    assert.equal(mod.answer, 42);
    await installer.remove("kesher-fake-main");
    assert.equal(existsSync(join(dir, "deps", "kesher-fake-main")), false);
  } finally {
    setDepsDir(before);
  }
});

test("a tarball that does not match its checksum installs nothing, says so calmly, and can be tried again", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-dep-"));
  const before = getDepsDir();
  try {
    const tar = await fakeTarball(dir, "kesher-bad", { "package.json": JSON.stringify({ name: "kesher-bad", version: "1.0.0" }), "index.js": "module.exports = 1;" });
    const lock: LockRoot[] = [{ pkg: "kesher-bad", version: "1.0.0", files: [{ path: "node_modules/kesher-bad", name: "kesher-bad", version: "1.0.0", integrity: "sha512-AAAA", bytes: tar.bytes }] }];
    setDepsDir(join(dir, "deps"));
    const installer = new DepInstaller(fakeDownloads(new Map([[tarballUrl({ name: "kesher-bad", version: "1.0.0" }), tar.tgz]])), { os: "linux", cpu: "x64", libc: "glibc" }, lock);
    await assert.rejects(installer.install("kesher-bad"), /checksum/);
    assert.equal(installer.state("kesher-bad")?.phase, "failed");
    assert.match(installer.state("kesher-bad")?.error ?? "", /not installed/);
    assert.equal(installedDep("kesher-bad"), false);
    assert.deepEqual(existsSync(join(dir, "deps")) ? await readdir(join(dir, "deps")) : [], [], "the work folder is removed");
    // A second press runs again (the failed state does not block it).
    await assert.rejects(installer.install("kesher-bad"), /checksum/);
    // A package that is not in the lock is refused, and a missing download is a failure, not a crash.
    await assert.rejects(installer.install("kesher-unknown"), /cannot be installed/);
  } finally {
    setDepsDir(before);
  }
});

test("a CommonJS package installed with one tap loads through lazyRequire, and the missing error names its installable", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-dep-"));
  const before = getDepsDir();
  try {
    setDepsDir(join(dir, "deps"));
    const folder = join(dir, "deps", "kesher-cjs", "node_modules", "kesher-cjs");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "package.json"), JSON.stringify({ name: "kesher-cjs", version: "1.0.0", main: "main.js" }));
    await writeFile(join(folder, "main.js"), "module.exports = { ok: 7 };");
    assert.throws(() => lazyRequire("kesher-cjs", "Test")(), MissingDependencyError, "no marker, not installed");
    await writeFile(join(dir, "deps", "kesher-cjs", ".kesher-dep.json"), "{}");
    assert.deepEqual(lazyRequire<{ ok: number }>("kesher-cjs", "Test")(), { ok: 7 });
    const err = new MissingDependencyError("docx", "Word export", "ייצוא Word");
    assert.equal(err.installId, "dep-docx");
    assert.equal(err.code, "KESHER_DEP_MISSING");
  } finally {
    setDepsDir(before);
  }
});

test("integrity check accepts the right hash and refuses others", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-dep-"));
  const f = join(dir, "x.bin");
  await writeFile(f, "hello");
  const good = `sha512-${createHash("sha512").update("hello").digest("base64")}`;
  assert.equal(await matchesIntegrity(f, good), true);
  assert.equal(await matchesIntegrity(f, "sha512-AAAA"), false);
  assert.equal(await matchesIntegrity(f, "sha1-abc"), false);
});
