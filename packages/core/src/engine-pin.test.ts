import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DownloadManager } from "@kesher/downloads";
import { digestOf, EngineLedgerFile, expectedHash, launchCheck, previousInstall, recordInstall, staleBuildDirs, type EngineInstall, type EngineLedger } from "./engine-pin.js";
import { LlamaEngine, type PlatformInfo, type Release } from "./llamacpp.js";

const H = (c: string) => c.repeat(64);
const inst = (tag: string, bin: string, sha = H("a")): EngineInstall => ({ tag, binaryPath: bin, assets: [{ name: `llama-${tag}-bin-win-cpu-x64.zip`, sha256: sha }], at: "2026-12-19T10:00:00Z" });

test("the hash: the one recorded for this build wins over GitHub's; GitHub's digest otherwise", () => {
  const ledger: EngineLedger = { installs: [inst("b100", "/e/llama.cpp/b100/llama-server", H("a"))] };
  assert.deepEqual(expectedHash(ledger, "b100", { name: "llama-b100-bin-win-cpu-x64.zip", digest: `sha256:${H("b")}` }), { sha256: H("a"), from: "pinned" });
  assert.deepEqual(expectedHash(ledger, "b200", { name: "llama-b200-bin-win-cpu-x64.zip", digest: `sha256:${H("C")}` }), { sha256: H("c"), from: "github" });
  assert.equal(expectedHash(ledger, "b200", { name: "x.zip", digest: null }), undefined);
  assert.equal(digestOf({ digest: "md5:abc" }), undefined);
});

test("ledger: newest first, capped, the way back skips the build in use and missing ones", () => {
  let l: EngineLedger = { installs: [] };
  for (let i = 1; i <= 7; i++) l = recordInstall(l, inst(`b${100 + i}`, `/e/llama.cpp/b${100 + i}/llama-server`));
  assert.equal(l.installs.length, 5);
  assert.equal(l.installs[0]!.tag, "b107");
  const there = new Set(["/e/llama.cpp/b105/llama-server"]);
  assert.equal(previousInstall(l, "/e/llama.cpp/b107/llama-server", (p) => there.has(p.replace(/\\/g, "/").replace(/^[A-Z]:/, "")))?.tag, "b105");
  assert.equal(previousInstall({ installs: [] }, undefined, () => true), undefined);
});

test("old build folders go, the one in use and the one before stay; nothing outside the record", () => {
  const root = resolve("/e", "llama.cpp");
  const l: EngineLedger = { installs: [inst("b3", join(root, "b3", "bin", "llama-server")), inst("b2", join(root, "b2", "llama-server")), inst("b1", join(root, "b1", "llama-server")), inst("x", join("/elsewhere", "llama-server"))] };
  assert.deepEqual(staleBuildDirs(l, root, join(root, "b3", "bin", "llama-server")), [join(root, "b1")]);
});

test("launch check: a build that names its version passes; one that fails or says nothing does not", async () => {
  assert.deepEqual(await launchCheck("x", async () => ({ code: 0, out: "ggml_cuda_init: found 1 CUDA devices\nversion: 6500 (abc1234)\nbuilt with MSVC" })), { ok: true, version: "version: 6500 (abc1234)" });
  const missing = await launchCheck("x", async () => ({ code: -1073741515, out: "\nThe code execution cannot proceed because cudart64_12.dll was not found." }));
  assert.equal(missing.ok, false);
  assert.match(missing.error ?? "", /cudart64_12\.dll/);
  assert.equal((await launchCheck("x", async () => ({ code: 0, out: "" }))).ok, false);
  assert.equal((await launchCheck("x", async () => { throw new Error("spawn ENOENT"); })).error, "spawn ENOENT");
});

test("ledger file: a damaged file reads as empty; a bad hash is dropped", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-pin-"));
  try {
    const f = new EngineLedgerFile(join(dir, "engine-installs.json"));
    assert.deepEqual(await f.load(), { installs: [] });
    await writeFile(join(dir, "engine-installs.json"), JSON.stringify({ installs: [inst("b1", "/x"), { ...inst("b2", "/y"), assets: [{ name: "a", sha256: "nope" }] }] }));
    assert.deepEqual((await f.load()).installs.map((i) => i.tag), ["b1"]);
    await writeFile(join(dir, "engine-installs.json"), "{");
    assert.deepEqual(await f.load(), { installs: [] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** A fake llama.cpp release with one archive holding a stand-in `llama-server`, served on loopback. */
async function fakeRelease(dir: string, tag: string): Promise<{ release: Release; platform: PlatformInfo; sha: string; close: () => void }> {
  const win = process.platform === "win32";
  const name = win ? `llama-${tag}-bin-win-cpu-x64.zip` : `llama-${tag}-bin-ubuntu-x64.tar.gz`;
  const src = join(dir, `src-${tag}`);
  await mkdir(src, { recursive: true });
  await writeFile(join(src, win ? "llama-server.exe" : "llama-server"), `fake ${tag}`);
  const archive = join(dir, name);
  // Windows' own bsdtar writes zip files (GNU tar from Git for Windows cannot).
  if (win) execFileSync(join(process.env.SystemRoot ?? "C:/Windows", "System32", "tar.exe"), ["-a", "-c", "-f", name, "-C", src.replace(/\\/g, "/"), "."], { cwd: dir });
  else execFileSync("tar", ["-czf", archive, "-C", src, "."]);
  const body = await readFile(archive);
  const server = createServer((_q, r) => r.end(body));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/${name}`;
  const sha = createHash("sha256").update(body).digest("hex");
  return {
    release: { tag_name: tag, assets: [{ name, browser_download_url: url, size: body.length, digest: `sha256:${sha}` }] },
    platform: { platform: win ? "win32" : "linux", arch: "x64", nvidia: false },
    sha,
    close: () => server.close(),
  };
}

test("install: checked by hash, launch-checked, recorded; a build that does not start leaves the old one in use", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-pin-"));
  const a = await fakeRelease(dir, "b100");
  const b = await fakeRelease(dir, "b200");
  try {
    const engine = new LlamaEngine({ dir, port: 0, args: [] });
    const ledger = new EngineLedgerFile(join(dir, "engine-installs.json"));
    const dm = new DownloadManager();
    const ok = async () => ({ ok: true, version: "version: 1" });
    const first = await engine.install(dm, a.platform, { ledger, check: ok, release: a.release });
    assert.equal(first.version, "b100");
    assert.deepEqual(first.assets.map((x) => x.sha256), [a.sha]);
    // The next build does not start: it is removed, b100 stays in use.
    await assert.rejects(engine.install(dm, b.platform, { ledger, check: async () => ({ ok: false, error: "missing dll" }), release: b.release }), /did not start.*missing dll.*stays in use/);
    assert.equal(engine.status().binaryPath, first.binaryPath);
    assert.equal(existsSync(join(dir, "llama.cpp", "b200")), false);
    // A changed archive (the hash recorded for b100 no longer matches) is refused.
    const tampered = { ...a.release, assets: [{ ...a.release.assets[0]!, digest: `sha256:${H("0")}` }] };
    const ledgerAfter = await ledger.load();
    ledgerAfter.installs[0]!.assets[0]!.sha256 = H("0");
    await ledger.save(ledgerAfter);
    await assert.rejects(engine.install(dm, a.platform, { ledger, check: ok, release: tampered }), /SHA-256 mismatch/);
    assert.equal(engine.status().binaryPath, first.binaryPath);
    assert.equal(existsSync(first.binaryPath), true);
    // A good b200 goes beside b100, which is kept as the way back.
    const second = await engine.install(dm, b.platform, { ledger, check: ok, release: b.release });
    const l = await ledger.load();
    assert.deepEqual(l.installs.map((i) => i.tag), ["b200", "b100"]);
    assert.equal(previousInstall(l, second.binaryPath, existsSync)?.tag, "b100");
    assert.equal((await engine.switchBuild(first.binaryPath, "b100", ok)).ok, true);
    assert.equal(engine.status().binaryPath, first.binaryPath);
  } finally {
    a.close();
    b.close();
    await rm(dir, { recursive: true, force: true });
  }
});
