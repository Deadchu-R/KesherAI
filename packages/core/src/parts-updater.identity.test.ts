import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import { buildManifest, signManifest, type PartName } from "./parts-manifest.js";
import { PartsUpdater, partDir, type PartsState } from "./parts-update.js";
// @ts-expect-error plain JavaScript without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const NOW = Date.UTC(2026, 0, 2, 3, 4, 5);
/** A made-up signing key from a fixed seed, so the cases are the same every time. */
const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 7)]), format: "der", type: "pkcs8" });
const PRIV = Buffer.alloc(32, 7).toString("base64");
const PUB = createPublicKey(privateKey).export({ format: "der", type: "spki" }).subarray(-32).toString("base64");

const zip = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])), { mtime: new Date(2026, 0, 1) });
const NAMES: PartName[] = ["core", "ui"];
const zips = { core: zip({ "dist/index.js": "export const v = 2;" }), ui: zip({ "index.html": "<p>שלום</p>" }) };
const manifest = buildManifest("1.2.0", "1.0.0", NAMES.map((name) => ({ name, file: `${name}-1.2.0.zip`, bytes: zips[name] })));

const release: Record<string, string> = {
  "manifest.json": Buffer.from(JSON.stringify(manifest)).toString("base64"),
  "manifest.sig": Buffer.from(`${signManifest(manifest, PRIV)}\n`).toString("base64"),
  "core-1.2.0.zip": Buffer.from(zips.core).toString("base64"),
  "ui-1.2.0.zip": Buffer.from(zips.ui).toString("base64"),
};

interface Case {
  name: string;
  shell: string;
  keys: string[];
  canRestart: boolean;
  restartFails?: boolean;
  active?: { version: string; hashes: Partial<Record<PartName, string>> };
  seed: Record<string, string>;
  assets: Record<string, string>;
}

const base = { shell: "1.1.0", keys: ["bm90LWEta2V5", PUB], canRestart: true, seed: {}, assets: release };
/** An asset in base64, or `x*N` for N letters x (no huge lines in the fixture). */
const bytes = (asset: string) => (asset.startsWith("x*") ? Buffer.alloc(Number(asset.slice(2)), "x") : Buffer.from(asset, "base64"));
const without = (name: string) => Object.fromEntries(Object.entries(release).filter(([k]) => k !== name));
const flipped = Buffer.from(zips.ui);
flipped[flipped.length - 1] = flipped[flipped.length - 1]! ^ 1;
const coreDir = partDir("core", manifest.parts[0]!.sha256);
const oldUi = partDir("ui", "a".repeat(64));
const pointer = JSON.stringify({ format: 1, version: "1.1.5", minShell: "1.0.0", parts: { core: { dir: coreDir, sha256: manifest.parts[0]!.sha256 }, ui: { dir: oldUi, sha256: "a".repeat(64) } }, previous: null });

const cases: Case[] = [
  { name: "update", ...base },
  { name: "reuses the live part", ...base, active: { version: "1.1.5", hashes: { core: manifest.parts[0]!.sha256, ui: "a".repeat(64) } }, seed: { "parts/active.json": pointer, [`parts/${coreDir}/.complete`]: "x", [`parts/${oldUi}/.complete`]: "x", "parts/core-000000000000/.complete": "x", "parts/staging-x/a": "x" } },
  { name: "up to date", ...base, shell: "1.2.0" },
  { name: "needs the installer", ...base, shell: "0.9.0" },
  { name: "no restart here", ...base, canRestart: false },
  { name: "wrong key", ...base, keys: ["bm90LWEta2V5"] },
  { name: "older than the floor", ...base, seed: { "parts-floor.json": '{"version":"2.0.0"}' } },
  { name: "no manifest", ...base, assets: without("manifest.json") },
  { name: "no signature", ...base, assets: without("manifest.sig") },
  { name: "manifest too big", ...base, assets: { ...release, "manifest.json": "x*262145" } },
  { name: "download missing", ...base, assets: without("ui-1.2.0.zip") },
  { name: "download changed", ...base, assets: { ...release, "ui-1.2.0.zip": flipped.toString("base64") } },
  { name: "download too big", ...base, assets: { ...release, "ui-1.2.0.zip": Buffer.concat([zips.ui, Buffer.from("more")]).toString("base64") } },
  { name: "download too short", ...base, assets: { ...release, "ui-1.2.0.zip": Buffer.from(zips.ui.subarray(1)).toString("base64") } },
  { name: "restart fails", ...base, restartFails: true },
  { name: "failed before", ...base, seed: { "parts/last.json": '{"version":"1.2.0","parts":["ui"],"bytes":1,"at":"x","ok":false}' } },
];

/** Waits for the run to come to rest. A restart that fails leaves "restarting" a moment later. */
async function settle(u: PartsUpdater, restartFails = false): Promise<PartsState> {
  for (let i = 0; i < 500; i++) {
    const s = u.state();
    if (!["downloading", "unpacking", "swapping", ...(restartFails ? ["restarting"] : [])].includes(s.phase)) return s;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("the update did not settle");
}

async function files(dir: string, under = ""): Promise<Array<[string, string]>> {
  const out: Array<[string, string]> = [];
  if (!existsSync(join(dir, under))) return out;
  for (const d of (await readdir(join(dir, under), { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const name = under ? `${under}/${d.name}` : d.name;
    if (d.isDirectory()) out.push(...(await files(dir, name)));
    else out.push([name, await readFile(join(dir, name), "utf8")]);
  }
  return out;
}

async function run(c: Case) {
  const dir = await mkdtemp(join(tmpdir(), "kesher-parts-id-"));
  for (const [name, content] of Object.entries(c.seed)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), content);
  }
  const got: string[] = [];
  const fallbacks: string[] = [];
  const u = new PartsUpdater({
    dataDir: dir, repo: "o/r", keys: c.keys, shellVersion: c.shell, active: c.active, base: "https://x", downloadDir: join(dir, "parts", "downloads"),
    fetch: (async (url: string) => {
      const name = String(url).split("/").pop()!;
      got.push(name);
      const asset = c.assets[name];
      return asset === undefined ? new Response("no", { status: 404 }) : new Response(bytes(asset));
    }) as unknown as typeof fetch,
    restartServer: c.canRestart ? async () => { if (c.restartFails) throw new Error("the shell did not restart"); } : undefined,
    onFallback: (reason) => void fallbacks.push(reason),
  });
  await u.load();
  const checked = await u.check();
  await u.apply();
  const applied = await settle(u, c.restartFails);
  const made = { ...c, checked, applied, got, fallbacks, files: await files(dir) };
  await rm(dir, { recursive: true, force: true });
  return made;
}

test("the parts updater matches its golden cases", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const made: unknown[] = [];
  for (const c of cases) made.push(await run(c));
  t.mock.timers.reset();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("parts_updater", made);
  assert.deepEqual((readGolden("parts_updater") as unknown[]).map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
