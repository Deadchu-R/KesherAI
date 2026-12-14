import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { argsHash, canonicalJson, CapabilityGateway, CapabilityMinter, pathArguments } from "./capability-gateway.js";

// Keys here are generated per test run (randomBytes); no real key is stored or read.

async function workspace(): Promise<{ root: string; outside: string; done: () => Promise<void> }> {
  const base = await mkdtemp(join(tmpdir(), "kesher-cap-"));
  const root = join(base, "ws");
  const outside = join(base, "outside");
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(root, "src", "a.ts"), "x");
  await writeFile(join(outside, "secret.txt"), "s");
  return { root, outside, done: () => rm(base, { recursive: true, force: true }) };
}

test("canonicalJson sorts keys at every level, so the hash ignores key order", () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: null }, u: undefined }), '{"a":{"c":null,"d":[1,{"x":1,"y":2}]},"b":1}');
  assert.equal(argsHash({ a: 1, b: 2 }), argsHash({ b: 2, a: 1 }));
  assert.notEqual(argsHash({ a: 1 }), argsHash({ a: 2 }));
});

test("pathArguments finds path-like names at any depth, file: URLs, not web URLs", () => {
  const got = pathArguments({ path: "a.txt", options: { outputDir: "out", files: ["x", "y"] }, url: "https://e.com", uri: "file:///tmp/z", text: "../not-a-path" });
  assert.deepEqual(got.sort(), ["/tmp/z", "a.txt", "out", "x", "y"].sort());
  assert.deepEqual(pathArguments({ where: "../w" }, ["where"]), ["../w"]);
});

test("a token works once, for its own tool, arguments and root", async () => {
  const ws = await workspace();
  try {
    const minter = CapabilityMinter.fromSeed(randomBytes(32));
    const gw = new CapabilityGateway({ publicKey: minter.publicKey, workspaceRoot: ws.root });
    const call = { tool: "mcp__fs__read_file", args: { path: "src/a.ts" } };
    const { token } = minter.mint(call, ws.root);
    assert.equal((await gw.authorize(token, { tool: "mcp__fs__write_file", args: call.args })).ok, false);
    assert.deepEqual(await gw.authorize(token, { tool: call.tool, args: { path: "src/b.ts" } }), { ok: false, reason: "args-mismatch" });
    // Refused calls do not spend the token.
    const ok = await gw.authorize(token, { tool: call.tool, args: { path: "src/a.ts" } });
    assert.equal(ok.ok, true);
    assert.deepEqual(await gw.authorize(token, call), { ok: false, reason: "replayed" });
  } finally {
    await ws.done();
  }
});

test("tool mismatch, expiry, bad signature, other key, other root and junk are refused with a reason", async () => {
  const ws = await workspace();
  try {
    let now = 1_000_000;
    const minter = CapabilityMinter.fromSeed(randomBytes(32), () => now);
    const gw = new CapabilityGateway({ publicKey: minter.publicKey, workspaceRoot: ws.root, now: () => now });
    const call = { tool: "read_file", args: { path: "src/a.ts" } };
    const r1 = await gw.authorize(minter.mint(call, ws.root).token, { tool: "write_file", args: call.args });
    assert.deepEqual([r1.ok, !r1.ok && r1.reason], [false, "tool-mismatch"]);

    const { token } = minter.mint(call, ws.root, 1000);
    now += 1001;
    assert.deepEqual(await gw.authorize(token, call), { ok: false, reason: "expired" });

    const fresh = minter.mint(call, ws.root).token;
    const [payload, sig] = fresh.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload!, "base64url").toString()), tool: "run_command" })).toString("base64url");
    assert.deepEqual(await gw.authorize(`${forged}.${sig}`, { tool: "run_command", args: call.args }), { ok: false, reason: "bad-signature" });

    const stranger = CapabilityMinter.fromSeed(randomBytes(32), () => now);
    assert.deepEqual(await gw.authorize(stranger.mint(call, ws.root).token, call), { ok: false, reason: "bad-signature" });

    assert.deepEqual(await gw.authorize(minter.mint(call, ws.outside).token, call), { ok: false, reason: "root-mismatch" });
    for (const junk of ["", "a.b.c", "nope", "x".repeat(9000), `${payload}.***`]) assert.deepEqual(await gw.authorize(junk, call), { ok: false, reason: "malformed" });
    assert.throws(() => minter.mint(call, "relative/root"));
  } finally {
    await ws.done();
  }
});

test("every path argument must resolve inside workspace_root: .., absolute, nested and symlinks", async () => {
  const ws = await workspace();
  try {
    const minter = CapabilityMinter.fromSeed(randomBytes(32));
    const gw = new CapabilityGateway({ publicKey: minter.publicKey });
    const tryCall = async (args: unknown) => {
      const call = { tool: "t", args };
      return gw.authorize(minter.mint(call, ws.root).token, call);
    };
    assert.equal((await tryCall({ path: "src/../src/a.ts" })).ok, true);
    assert.equal((await tryCall({ path: "new/file.txt" })).ok, true);
    assert.equal((await tryCall({ path: join(ws.root, "src", "a.ts") })).ok, true);
    for (const bad of [{ path: "../outside/secret.txt" }, { path: join(ws.outside, "secret.txt") }, { opts: { targetDir: "src/../../outside" } }, { files: ["src/a.ts", "../../x"] }]) {
      const r = await tryCall(bad);
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.equal(!r.ok && r.reason, "path-outside");
    }
    // A link inside the workspace that points out of it.
    let linked = true;
    try {
      await symlink(ws.outside, join(ws.root, "escape"), "junction");
    } catch {
      linked = false; // no permission to make links here: skip that part
    }
    if (linked) {
      const r = await tryCall({ path: "escape/secret.txt" });
      assert.deepEqual([r.ok, !r.ok && r.reason], [false, "path-outside"]);
    }
  } finally {
    await ws.done();
  }
});

test("spent nonces survive a restart through the nonce file; the key file is made once", async () => {
  const ws = await workspace();
  try {
    const keyFile = join(ws.outside, "cap.key");
    const nonceFile = join(ws.outside, "nonces.json");
    const minter = await CapabilityMinter.fromFile(keyFile);
    assert.equal((await CapabilityMinter.fromFile(keyFile)).publicKey, minter.publicKey);
    const call = { tool: "t", args: { path: "src/a.ts" } };
    const { token } = minter.mint(call, ws.root);
    assert.equal((await new CapabilityGateway({ publicKey: minter.publicKey, nonceFile }).authorize(token, call)).ok, true);
    assert.deepEqual(await new CapabilityGateway({ publicKey: minter.publicKey, nonceFile }).authorize(token, call), { ok: false, reason: "replayed" });
  } finally {
    await ws.done();
  }
});

test("two concurrent uses of one token: exactly one runs", async () => {
  const ws = await workspace();
  try {
    const minter = CapabilityMinter.fromSeed(randomBytes(32));
    const gw = new CapabilityGateway({ publicKey: minter.publicKey });
    const call = { tool: "t", args: { path: "src/a.ts" } };
    const { token } = minter.mint(call, ws.root);
    const results = await Promise.all([gw.authorize(token, call), gw.authorize(token, call), gw.authorize(token, call)]);
    assert.equal(results.filter((r) => r.ok).length, 1);
  } finally {
    await ws.done();
  }
});
