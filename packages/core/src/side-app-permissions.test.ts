import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { bundleHash, checkStaticBundle, defaultKillTree, findRemoteScripts, SideAppPermissions } from "./side-app-permissions.js";

const enc = new TextEncoder();
const bundle = (files: Record<string, string>) => new Map(Object.entries(files).map(([k, v]) => [k, enc.encode(v)] as const));
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const REMOTE = "https://cdn.example.com/lib.js";

test("grants are pinned to the bundle hash", () => {
  const files = bundle({ "index.html": "<script src=\"./app.js\"></script>", "app.js": "console.log(1)" });
  const h = bundleHash(files);
  const p = new SideAppPermissions(async () => undefined);
  assert.ok(!("error" in p.grant("notes", 3, h, ["fs.read"], { files })));
  assert.deepEqual(p.check("notes", h, "fs.read"), { ok: true });
  assert.deepEqual(p.check("notes", h, "net"), { ok: false, reason: "not-granted", detail: "net" });
  const changed = bundleHash(bundle({ "index.html": "<script src=\"./app.js\"></script>", "app.js": "console.log(2)" }));
  assert.deepEqual(p.check("notes", changed, "fs.read"), { ok: false, reason: "bundle-changed" });
  assert.deepEqual(p.check("other", h, "fs.read"), { ok: false, reason: "no-grant" });
  assert.ok("error" in p.grant("notes", 2, "not-a-hash", ["fs.read"]));
});

test("Tier 2 and 3 block unpinned remote scripts; Tier 1 does not", () => {
  const files = bundle({ "index.html": `<script src="${REMOTE}"></script>`, "a.mjs": "import x from 'https://esm.example.com/x.js'; import('./local.js')" });
  assert.deepEqual(findRemoteScripts(files).map((r) => r.url).sort(), ["https://cdn.example.com/lib.js", "https://esm.example.com/x.js"]);
  assert.equal(checkStaticBundle(1, files).ok, true);
  assert.equal(checkStaticBundle(2, files).ok, false);
  assert.equal(checkStaticBundle(3, files, { [REMOTE]: sha("lib") }).ok, false, "the second one is still unpinned");
  const p = new SideAppPermissions(async () => undefined);
  assert.ok("error" in p.grant("app", 2, bundleHash(files), ["net"], { files }));
  const g = p.grant("app", 2, bundleHash(files), ["net"], { files, remoteScripts: { [REMOTE]: sha("lib"), "https://esm.example.com/x.js": sha("x") } });
  assert.ok(!("error" in g));
  assert.deepEqual(p.checkRemoteScript("app", REMOTE, "lib"), { ok: true });
  assert.equal(p.checkRemoteScript("app", REMOTE, "lib changed").ok, false);
  assert.equal(p.checkRemoteScript("app", "https://evil.example.com/y.js", "y").ok, false);
  p.grant("first", 1, bundleHash(files), [], { files });
  assert.deepEqual(p.checkRemoteScript("first", "https://any.example.com/z.js", "z"), { ok: true });
});

test("revoke drops the grant and kills every tracked process tree", async () => {
  const killed: number[] = [];
  const p = new SideAppPermissions(async (pid) => void killed.push(pid));
  const h = sha("bundle");
  p.grant("app", 3, h, ["fs.read"]);
  p.track("app", 101);
  p.track("app", 102);
  p.track("app", 103);
  p.untrack("app", 103);
  assert.deepEqual((await p.revoke("app")).sort(), [101, 102]);
  assert.deepEqual(killed.sort(), [101, 102]);
  assert.deepEqual(p.check("app", h, "fs.read"), { ok: false, reason: "no-grant" });
  assert.deepEqual(await p.revoke("app"), []);
});

test("the default kill stops a real child process", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: process.platform !== "win32", stdio: "ignore" });
  const exited = new Promise<void>((done) => child.once("exit", () => done()));
  await defaultKillTree(child.pid!);
  await exited;
  assert.ok(child.exitCode !== 0 || child.signalCode !== null);
});
