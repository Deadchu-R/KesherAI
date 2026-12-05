import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareVersions as coreCompare, expectedSha512 as coreSha, installSpaceError as coreSpace, MIN_INSTALL_FREE as coreMin } from "../../core/src/updates.js";
import { compareVersions as sharedCompare, expectedSha512 as sharedSha, installSpaceError as sharedSpace } from "../../shared/src/update-helpers.js";
import { compareVersions, expectedSha512, installSpaceError, installerPath, MIN_INSTALL_FREE, MIN_INSTALL_FREE_AFTER_CLEANUP, companionFilesChanged, parseLatest, updateKesher, type UpdateEnv } from "./updater.js";

const SHA = createHash("sha512").update("installer-bytes").digest("base64");
const YML = `version: 0.6.560\nfiles:\n  - url: KesherAI-Setup-0.6.560.exe\n    sha512: ${SHA}\n    size: 15\npath: KesherAI-Setup-0.6.560.exe\nsha512: ${SHA}\n`;

test("the Companion's helpers are the shared ones, and its copy of the file is equal to the source", async () => {
  assert.equal(await readFile(join(import.meta.dirname, "update-helpers.ts"), "utf8"), await readFile(join(import.meta.dirname, "../../shared/src/update-helpers.ts"), "utf8"));
  assert.deepEqual(installSpaceError(1024 ** 3), sharedSpace(1024 ** 3));
  assert.equal(Math.sign(compareVersions("0.6.551", "0.6.552")), Math.sign(sharedCompare("0.6.551", "0.6.552")));
  assert.equal(expectedSha512(YML, "KesherAI-Setup-0.6.560.exe"), sharedSha(YML, "KesherAI-Setup-0.6.560.exe"));
  assert.equal(MIN_INSTALL_FREE, 5 * 1024 ** 3);
  assert.equal(MIN_INSTALL_FREE_AFTER_CLEANUP, 3 * 1024 ** 3);
});

test("core's update uses the shared helpers (one line, English then Hebrew)", () => {
  assert.equal(coreCompare, sharedCompare);
  assert.equal(coreSha, sharedSha);
  assert.equal(coreMin, MIN_INSTALL_FREE);
  assert.equal(coreSpace(10 * 1024 ** 3), undefined);
  const say = sharedSpace(1024 ** 3)!;
  assert.equal(coreSpace(1024 ** 3), `${say.en} / ${say.he}`);
  assert.match(say.en, /1\.0 GB free, at least 5 GB/);
  assert.equal(sharedSpace(Number.NaN), undefined);
  assert.ok(compareVersions("0.10.0", "0.9.9") > 0 && compareVersions("v1.0.0", "1.0.0") === 0);
  assert.equal(expectedSha512(YML, "KesherAI-Setup-0.6.560.exe"), SHA);
});

test("the feed gives the version, the Setup file and its checksum", () => {
  assert.deepEqual(parseLatest(YML), { version: "0.6.560", file: "KesherAI-Setup-0.6.560.exe", sha512: SHA });
});

test("a feed that points at another place is refused", () => {
  assert.equal(parseLatest(YML.replaceAll("KesherAI-Setup-0.6.560.exe", "..\\evil-Setup.exe")), undefined);
  assert.equal(parseLatest("version: 1.0.0\n"), undefined);
});

test("only the installer being kept stays in the installer folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-comp-"));
  const dir = join(root, "kesher-installer");
  await mkdir(dir);
  await writeFile(join(dir, "old-Setup.exe"), "x");
  const p = await installerPath("KesherAI-Setup-1.exe", root);
  assert.equal(p, join(dir, "KesherAI-Setup-1.exe"));
  assert.deepEqual(await readdir(dir), []);
});

async function env(over: Partial<UpdateEnv> & { feed?: string; body?: string; current?: string }) {
  const tmp = await mkdtemp(join(tmpdir(), "kesher-comp-"));
  const events: string[] = [];
  const e: UpdateEnv = {
    repo: "o/r",
    tmp,
    currentVersion: async () => over.current ?? "0.6.551",
    fetch: (async (url: string) => (String(url).endsWith("latest.yml") ? new Response(over.feed ?? YML) : new Response(over.body ?? "installer-bytes"))) as typeof fetch,
    free: async () => 50 * 1024 ** 3,
    stopApp: async () => void events.push("stop"),
    runInstaller: async (f) => void events.push(`run:${f.split(/[\\/]/).pop()}`),
    setPhase: (p) => void events.push(p),
    ...over,
  };
  return { e, events, tmp };
}

test("a newer version is downloaded, checked, then KesherAI is closed and the installer runs", async () => {
  const { e, events, tmp } = await env({});
  const r = await updateKesher(e);
  assert.equal(r.ok, true);
  assert.deepEqual(events, ["checking", "downloading", "installing", "stop", "run:KesherAI-Setup-0.6.560.exe"]);
  assert.equal(await readFile(join(tmp, "kesher-installer", "KesherAI-Setup-0.6.560.exe"), "utf8"), "installer-bytes");
});

test("the same version is not installed again", async () => {
  const { e, events } = await env({ current: "0.6.560" });
  const r = await updateKesher(e);
  assert.equal(r.ok, true);
  assert.match(r.say.en, /up to date/);
  assert.ok(!events.includes("stop"));
});

test("a full drive stops the update before any download, with the same words as the app", async () => {
  const { e, events } = await env({ free: async () => 1024 ** 3 });
  const r = await updateKesher(e);
  assert.equal(r.ok, false);
  assert.match(r.say.en, /Not enough free space/);
  assert.ok(!events.includes("downloading"));
});

test("a download that does not match its checksum is deleted and not run", async () => {
  const { e, events, tmp } = await env({ body: "tampered" });
  const r = await updateKesher(e);
  assert.equal(r.ok, false);
  assert.match(r.say.en, /checksum/);
  assert.ok(!events.includes("stop"));
  assert.deepEqual(await readdir(join(tmp, "kesher-installer")), []);
});

test("an unreachable GitHub is a message, not a crash", async () => {
  const { e } = await env({ fetch: (async () => { throw new Error("offline"); }) as typeof fetch });
  const r = await updateKesher(e);
  assert.equal(r.ok, false);
  assert.match(r.say.en, /could not be reached/);
});

test("the Companion starts itself again only when its files on disk are newer than the code it runs", () => {
  assert.equal(companionFilesChanged("0.6.569", "0.6.570"), true);
  assert.equal(companionFilesChanged("0.6.569", "0.6.569"), false);
  assert.equal(companionFilesChanged("0.6.570", "0.6.569"), false);
  assert.equal(companionFilesChanged("0.6.569", "0.0.0"), false);
});
