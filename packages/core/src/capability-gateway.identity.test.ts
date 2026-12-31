import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { argsHash, canonicalJson, CapabilityGateway, CapabilityMinter, CAPABILITY_TTL_MS, pathArguments } from "./capability-gateway.js";

const SEED = Buffer.alloc(32, 7);
const NOW = 1_800_000_000_000;

const VALUES: unknown[] = [null, true, 1.5, 1e21, -0, "שלום\u2028\"", [], [null, [1]], {}, { b: 1, a: { d: [], c: "x" }, "א": 2, "10": 1, "9": 2, "\ud83d\ude00": 3, "\uffff": 4 }];
const PATHS: unknown[] = [
  null, "x", [{ path: "a" }], { Path: "a", file_path: ["b", ["c"], 3], "Work-Dir": "d", outPUT_dir: "e", profile: "f", other: "g", deep: { url: "h", dest: "i" } },
  { uri: ["http://x.test/a", "https://y", "file:///w/a%20b", "FILE:///w/../etc", "file:///w/%2e%2E/x", "file://host/h/p?q#f", "file:foo/./bar/..", "file:///C:/x", "file:\\\\srv\\s", "file:///bad%zz", "c:/x", "a://b", "ab:c"] },
  { x: { x: { x: { x: { x: { x: { x: { x: { x: { x: { x: { x: { x: { x: { x: { x: { x: { x: { x: { x: { x: { path: "too deep" } } } } } } } } } } } } } } } } } } } } } },
];

test("capability_gateway identity", async (t) => {
  const cases: unknown[] = [{ op: "ttl", expected: CAPABILITY_TTL_MS }];
  for (const value of VALUES) cases.push({ op: "json", value, expected: [canonicalJson(value), argsHash(value)] });
  for (const args of PATHS) cases.push({ op: "paths", args, expected: [pathArguments(args), pathArguments(args, ["url"])] });

  const minter = CapabilityMinter.fromSeed(SEED, () => NOW);
  // The nonce is random; replay the recorded ones so the tokens can be compared byte for byte.
  if (process.env.KESHER_GOLDEN_WRITE !== "1") {
    const nonces = (readGolden("capability_gateway") as Array<{ op: string; nonce?: string }>).filter((c) => c.op === "mint" && c.nonce).map((c) => Buffer.from(c.nonce!, "base64url"));
    const crypto = createRequire(import.meta.url)("node:crypto") as typeof import("node:crypto");
    const random = crypto.randomBytes;
    t.mock.method(crypto, "randomBytes", ((size: number) => (size === 16 && nonces.length ? nonces.shift()! : random(size))) as never);
    syncBuiltinESMExports();
  }
  for (const [tool, args, root] of [["read", { path: "a" }, "/w"], ["mcp__s__t", null, "/שלום"], ["t", [1], "rel"]] as const) {
    try {
      const { token, claims } = minter.mint({ tool, args }, root);
      cases.push({ op: "mint", tool, args, root, now: NOW, nonce: claims.nonce, expected: { token, publicKey: minter.publicKey } });
    } catch (e) {
      cases.push({ op: "mint", tool, args, root, now: NOW, nonce: "", expected: { error: (e as Error).message } });
    }
  }

  const dir = await mkdtemp(join(tmpdir(), "cap-identity-"));
  try {
    const root = join(dir, "ws");
    await mkdir(root);
    await writeFile(join(dir, "secret"), "x");
    await symlink(dir, join(root, "out"));
    const gateway = new CapabilityGateway({ publicKey: minter.publicKey, workspaceRoot: root, now: () => NOW });
    const ok = minter.mint({ tool: "read", args: { path: "a" } }, root).token;
    const [payload, sig] = ok.split(".") as [string, string];
    const late = CapabilityMinter.fromSeed(SEED, () => NOW - CAPABILITY_TTL_MS - 1);
    const stranger = CapabilityMinter.fromSeed(Buffer.alloc(32, 8), () => NOW);
    const bad = (path: string) => minter.mint({ tool: "read", args: { path } }, root).token;
    /** Token, tool and arguments, in order against one gateway. `<root>` stands for the workspace. */
    const steps: Array<[string, string, string, unknown]> = [
      ["short", "abc", "read", {}], ["three", `${ok}.x`, "read", {}], ["chars", `a+.${sig}`, "read", {}], ["long", "a".repeat(8193), "read", {}],
      ["signature", `${payload}.AAAA`, "read", {}], ["stranger", stranger.mint({ tool: "read", args: {} }, root).token, "read", {}],
      ["expired", late.mint({ tool: "read", args: {} }, root).token, "read", {}],
      ["tool", ok, "write", { path: "a" }], ["args", ok, "read", { path: "b" }],
      ["root", minter.mint({ tool: "read", args: {} }, dir).token, "read", {}],
      ["dots", bad("../secret"), "read", { path: "../secret" }], ["link", bad("out/secret"), "read", { path: "out/secret" }],
      ["url", bad("file:///etc/passwd"), "read", { path: "file:///etc/passwd" }],
      ["good", ok, "read", { path: "a" }], ["again", ok, "read", { path: "a" }],
    ];
    for (const [name, token, tool, args] of steps) {
      const r = await gateway.authorize(token, { tool, args });
      const detail = !r.ok && r.reason === "tool-mismatch" ? r.detail : null;
      cases.push({ op: "step", name, tool, args, expected: r.ok ? "ok" : r.reason, detail, made: name === "good" || name === "again" ? "good" : name });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    const fixture = new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/capability_gateway.jsonl", import.meta.url);
    assert.ok(!existsSync(fixture), "the identity fixture already exists");
    writeGolden("capability_gateway", cases);
  }
  assert.deepEqual(readGolden("capability_gateway").map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
