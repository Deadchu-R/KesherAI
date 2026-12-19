import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { checkMinisign, parseMinisig, parseMinisignKey } from "./mcpb-minisign.js";
import { ExtensionStore, McpbError } from "./mcpb.js";

/** A Minisign key pair made the way `minisign -G` lays it out (the key id is 8 bytes). */
function keyPair(idByte = 7) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const id = Buffer.alloc(8, idByte);
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url");
  return { id, privateKey, pub: `untrusted comment: minisign public key\n${Buffer.concat([Buffer.from("Ed"), id, raw]).toString("base64")}\n` };
}

/** A `.minisig` file like `minisign -S` writes (`ED`: over BLAKE2b-512 of the file). */
function minisig(file: Uint8Array, k: { id: Buffer; privateKey: KeyObject }, opts: { prehash?: boolean; comment?: string } = {}) {
  const prehash = opts.prehash ?? true;
  const sig = sign(null, prehash ? createHash("blake2b512").update(file).digest() : file, k.privateKey);
  const comment = opts.comment ?? "timestamp:1 file:tool.mcpb";
  const global = sign(null, Buffer.concat([sig, Buffer.from(comment)]), k.privateKey);
  const line = Buffer.concat([Buffer.from(prehash ? "ED" : "Ed"), k.id, sig]).toString("base64");
  return `untrusted comment: signature from minisign secret key\n${line}\ntrusted comment: ${comment}\n${global.toString("base64")}\n`;
}

const file = strToU8("bundle bytes");

test("reads a Minisign key and signature", () => {
  const k = keyPair();
  const pk = parseMinisignKey(k.pub);
  assert.equal(pk.id, "0707070707070707");
  const s = parseMinisig(minisig(file, k));
  assert.equal(s.prehashed, true);
  assert.equal(s.trustedComment, "timestamp:1 file:tool.mcpb");
  assert.throws(() => parseMinisignKey("not a key"));
  assert.throws(() => parseMinisig("one line"));
});

test("a valid signature is signed by a trusted key, untrusted by another", () => {
  const k = keyPair();
  for (const prehash of [true, false]) {
    const sig = minisig(file, k, { prehash });
    assert.equal(checkMinisign(file, sig, k.pub, [k.pub]).status, "signed");
    const other = checkMinisign(file, sig, k.pub);
    assert.equal(other.status, "untrusted");
    assert.equal(other.method, "minisign");
    assert.equal(other.fingerprint, "0707070707070707");
  }
});

test("a changed file, comment or key is invalid", () => {
  const k = keyPair();
  const sig = minisig(file, k);
  assert.match(checkMinisign(strToU8("bundle bytez"), sig, k.pub).reason ?? "", /changed after/);
  const lines = sig.split("\n");
  lines[2] = "trusted comment: something else";
  assert.match(checkMinisign(file, lines.join("\n"), k.pub).reason ?? "", /trusted comment/);
  assert.match(checkMinisign(file, sig, keyPair(9).pub).reason ?? "", /another key/);
  const same = keyPair();
  assert.equal(checkMinisign(file, sig, same.pub).status, "invalid");
  assert.equal(checkMinisign(file, "junk", k.pub).status, "invalid");
});

test("install checks the Minisign signature before unpacking and refuses a bad one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-ext-sig-"));
  const host = { upsert: async () => undefined, remove: async () => undefined };
  const s = new ExtensionStore(dir, host, { seal: (t) => t, unseal: (t) => t });
  const manifest = JSON.stringify({ manifest_version: "0.2", name: "Signed", version: "1.0.0", description: "x", author: { name: "A" }, server: { type: "node", entry_point: "index.js", mcp_config: { command: "node", args: ["index.js"] } } });
  const bytes = zipSync({ "manifest.json": strToU8(manifest), "index.js": strToU8("// s") });
  const k = keyPair();
  const sig = minisig(bytes, k);
  await assert.rejects(() => s.install(bytes, { signature: minisig(strToU8("other"), k), publicKey: k.pub }), McpbError);
  assert.deepEqual(await readdir(dir), []);
  assert.equal((await s.install(bytes, { signature: sig, publicKey: k.pub })).signature?.status, "untrusted");
  await writeFile(join(dir, "trusted-minisign-keys.txt"), `# publishers\n${k.pub}`);
  const info = await s.install(bytes, { signature: sig, publicKey: k.pub });
  assert.equal(info.signature?.status, "signed");
  assert.equal(info.signature?.method, "minisign");
});
