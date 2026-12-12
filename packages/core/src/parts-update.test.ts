import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { buildManifest, signManifest, type PartName } from "./parts-manifest.js";
import { PartsUpdater, partDir, pointerFile, pruneParts, readPointer, unpackPart, writePointer, type PartsState } from "./parts-update.js";

/** A key pair in the raw base64 form the app and CI use. */
function keys() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    priv: privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32).toString("base64"),
    pub: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"),
  };
}

/** One fixed file time, so the same files always zip to the same bytes (zip times have 2-second steps, and a slow run can cross one). */
const ZIP_TIME = new Date(2026, 0, 1);

/** A fake release: real zips, a signed manifest, served by a fake fetch that counts what was downloaded. */
function release(version: string, minShell: string, files: Record<PartName, Record<string, string>>, priv: string) {
  const zips = Object.fromEntries((Object.keys(files) as PartName[]).map((n) => [n, zipSync(Object.fromEntries(Object.entries(files[n]).map(([k, v]) => [k, strToU8(v)])), { mtime: ZIP_TIME })])) as Record<PartName, Uint8Array>;
  const manifest = buildManifest(version, minShell, (Object.keys(zips) as PartName[]).map((name) => ({ name, file: `${name}-${version}.zip`, bytes: zips[name] })));
  const assets = new Map<string, Uint8Array | string>([["manifest.json", JSON.stringify(manifest)], ["manifest.sig", signManifest(manifest, priv)]]);
  for (const n of Object.keys(zips) as PartName[]) assets.set(`${n}-${version}.zip`, zips[n]);
  const got: string[] = [];
  const fetch = (async (url: string) => {
    const name = String(url).split("/").pop()!;
    const a = assets.get(name);
    got.push(name);
    return a === undefined ? new Response("no", { status: 404 }) : new Response(a);
  }) as unknown as typeof globalThis.fetch;
  return { manifest, assets, fetch, got, zips };
}

/** Waits until the updater leaves its busy phases. */
async function settle(u: PartsUpdater): Promise<PartsState> {
  for (let i = 0; i < 200; i++) {
    const s = u.state();
    if (!["downloading", "unpacking", "swapping"].includes(s.phase)) return s;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("the update did not settle");
}

const FILES = (tag: string): Record<PartName, Record<string, string>> => ({
  core: { "packages/core/dist/index.js": `export const v = "${tag}";`, "packages/shared/dist/index.js": "export {};" },
  ui: { "index.html": `<p>${tag}</p>`, "assets/app.js": "1" },
});

test("parts update: a signed release is downloaded, unpacked, swapped in and the server restarted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-parts-upd-"));
  try {
    const k = keys();
    const r = release("1.2.0", "1.0.0", FILES("new"), k.priv);
    let restarts = 0;
    const u = new PartsUpdater({ dataDir: dir, repo: "o/r", keys: ["bm90LWEta2V5", k.pub], shellVersion: "1.1.0", fetch: r.fetch, base: "https://x", downloadDir: join(dir, "dl"), restartServer: async () => void restarts++ });
    const checked = await u.check();
    assert.equal(checked.phase, "ready");
    assert.equal(checked.offer?.action, "parts");
    // The shell's own code has no known hashes: both parts are new.
    assert.deepEqual(checked.offer?.changed.map((c) => c.name).sort(), ["core", "ui"]);
    await u.apply();
    const done = await settle(u);
    assert.equal(done.phase, "restarting", done.error);
    assert.equal(restarts, 1);
    const p = await readPointer(dir);
    assert.equal(p?.version, "1.2.0");
    assert.equal(p?.previous, null);
    assert.equal(p?.trial?.tries, 0);
    const core = join(dir, "parts", p!.parts.core.dir);
    assert.equal(await readFile(join(core, "packages", "core", "dist", "index.js"), "utf8"), 'export const v = "new";');
    assert.equal(await readFile(join(dir, "parts", p!.parts.ui.dir, "index.html"), "utf8"), "<p>new</p>");
    // The downloads are deleted after the swap, no staging folder is left.
    assert.equal(existsSync(join(dir, "dl")), false);
    assert.equal((await readdir(join(dir, "parts"))).some((f) => f.startsWith("staging-")), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("parts update: only the changed part is downloaded; the old set is kept for rollback", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-parts-upd-"));
  try {
    const k = keys();
    const first = release("1.2.0", "1.0.0", FILES("a"), k.priv);
    const coreSha = first.manifest.parts.find((p) => p.name === "core")!.sha256;
    const uiSha = first.manifest.parts.find((p) => p.name === "ui")!.sha256;
    for (const p of first.manifest.parts) await unpackPart(dir, p, first.zips[p.name]);
    await writePointer(dir, { format: 1, version: "1.2.0", minShell: "1.0.0", parts: { core: { dir: partDir("core", coreSha), sha256: coreSha }, ui: { dir: partDir("ui", uiSha), sha256: uiSha } }, previous: null });
    // 1.3.0 changes only the interface.
    const next = release("1.3.0", "1.0.0", { core: FILES("a").core, ui: FILES("b").ui }, k.priv);
    const u = new PartsUpdater({ dataDir: dir, repo: "o/r", keys: [k.pub], shellVersion: "1.1.0", active: { version: "1.2.0", hashes: { core: coreSha, ui: uiSha } }, fetch: next.fetch, base: "https://x", downloadDir: join(dir, "dl"), restartServer: async () => undefined });
    const c = await u.check();
    assert.deepEqual(c.offer?.changed.map((x) => x.name), ["ui"]);
    await u.apply();
    assert.equal((await settle(u)).phase, "restarting");
    assert.equal(next.got.includes("core-1.3.0.zip"), false);
    const p = await readPointer(dir);
    assert.equal(p?.version, "1.3.0");
    assert.equal(p?.parts.core.dir, partDir("core", coreSha));
    assert.equal(p?.previous?.version, "1.2.0");
    // Nothing the pointer or its previous set uses is pruned.
    await pruneParts(dir);
    assert.ok(existsSync(join(dir, "parts", partDir("ui", uiSha))));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("parts update: a bad signature, a changed zip and a too-new shell keep the old version and fall back", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-parts-upd-"));
  try {
    const k = keys();
    const other = keys();
    // Signed by a key the app does not hold.
    const forged = release("1.2.0", "1.0.0", FILES("x"), other.priv);
    const reasons: string[] = [];
    let u = new PartsUpdater({ dataDir: dir, repo: "o/r", keys: [k.pub], shellVersion: "1.1.0", fetch: forged.fetch, base: "https://x", restartServer: async () => undefined, onFallback: (r) => reasons.push(r) });
    assert.equal((await u.check()).phase, "failed");
    assert.equal(existsSync(pointerFile(dir)), false);

    // A zip changed after signing: refused while it streams in, nothing swapped.
    const r = release("1.2.0", "1.0.0", FILES("y"), k.priv);
    const ui = r.zips.ui;
    r.assets.set("ui-1.2.0.zip", Uint8Array.from(ui, (b, i) => (i === 40 ? b ^ 1 : b)));
    u = new PartsUpdater({ dataDir: dir, repo: "o/r", keys: [k.pub], shellVersion: "1.1.0", fetch: r.fetch, base: "https://x", downloadDir: join(dir, "dl"), restartServer: async () => assert.fail("must not restart"), onFallback: (x) => reasons.push(x) });
    await u.apply();
    const s = await settle(u);
    assert.equal(s.phase, "failed");
    assert.equal(s.fallback, true);
    assert.match(reasons.at(-1)!, /does not match/);
    assert.equal(existsSync(pointerFile(dir)), false);

    // The release needs a newer shell: the full installer, nothing downloaded.
    const shell = release("1.2.0", "1.2.0", FILES("z"), k.priv);
    u = new PartsUpdater({ dataDir: dir, repo: "o/r", keys: [k.pub], shellVersion: "1.1.0", fetch: shell.fetch, base: "https://x", restartServer: async () => undefined, onFallback: (x) => reasons.push(x) });
    assert.equal((await u.check()).offer?.action, "installer");
    await u.apply();
    assert.match(reasons.at(-1)!, /full installer/);
    assert.equal(shell.got.some((n) => n.endsWith(".zip")), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("parts update: after a restart, the new version running is done; a rolled-back one is a failure and goes to the installer", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-parts-upd-"));
  try {
    const k = keys();
    await mkdir(join(dir, "parts"), { recursive: true });
    const last = { version: "1.2.0", parts: ["ui"], bytes: 10, at: "2026-12-07T00:00:00Z", ok: true, pending: true };
    await writeFile(join(dir, "parts", "last.json"), JSON.stringify(last));
    const ok = new PartsUpdater({ dataDir: dir, repo: "o/r", keys: [k.pub], shellVersion: "1.1.0", active: { version: "1.2.0", hashes: {} } });
    await ok.load();
    assert.equal(ok.state().phase, "done");
    assert.equal(ok.state().running.fromParts, true);

    await writeFile(join(dir, "parts", "last.json"), JSON.stringify(last));
    const back = new PartsUpdater({ dataDir: dir, repo: "o/r", keys: [k.pub], shellVersion: "1.1.0", fetch: release("1.2.0", "1.0.0", FILES("q"), k.priv).fetch, base: "https://x", restartServer: async () => undefined });
    await back.load();
    assert.equal(back.state().phase, "failed");
    assert.equal(back.state().fallback, true);
    // The same version is not tried in parts again.
    const c = await back.check();
    assert.equal(c.offer?.action, "installer");
    assert.equal(c.offer?.why, "failed-before");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("parts update: a pointer with a path instead of a folder name is ignored", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-parts-upd-"));
  try {
    await mkdir(join(dir, "parts"), { recursive: true });
    const sha = "a".repeat(64);
    await writeFile(pointerFile(dir), JSON.stringify({ format: 1, version: "1.0.0", minShell: "1.0.0", parts: { core: { dir: `..${"/"}evil`, sha256: sha }, ui: { dir: "ui-aaaaaaaaaaaa", sha256: sha } } }));
    assert.equal(await readPointer(dir), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
