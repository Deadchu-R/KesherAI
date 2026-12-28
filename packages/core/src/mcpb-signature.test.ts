import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { test } from "node:test";
import { checkMcpbSignature, splitSignature } from "./mcpb-signature.js";
import { B_ZIP, CA_PEM, CHAIN_CA_PEM, CHAIN_P7, LEAF_P7, SELF_P7, TLSLEAF_P7, WEB_CHAIN_P7 } from "./mcpb-signature.fixture.js";

const zip = Buffer.from(B_ZIP, "base64");
const roots = [new X509Certificate(CA_PEM)];

/** A bundle signed the way `mcpb sign` writes it. */
function signed(content: Uint8Array, p7b64: string): Buffer {
  const sig = Buffer.from(p7b64, "base64");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(sig.length, 0);
  return Buffer.concat([content, Buffer.from("MCPB_SIG_V1"), len, sig, Buffer.from("MCPB_SIG_END")]);
}

test("an unsigned bundle stays as it is", () => {
  const r = checkMcpbSignature(zip, { roots });
  assert.equal(r.signature.status, "unsigned");
  assert.equal(r.content.length, zip.length);
});

test("a bundle signed by a code-signing certificate under a trusted root is signed, and its ZIP comes back", () => {
  const r = checkMcpbSignature(signed(zip, LEAF_P7), { roots });
  assert.equal(r.signature.status, "signed", r.signature.reason);
  assert.equal(r.signature.publisher, "Test Publisher");
  assert.equal(r.signature.issuer, "Kesher Test Root CA");
  assert.match(r.signature.fingerprint ?? "", /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  assert.ok(Buffer.from(r.content).equals(zip));
});

test("the same signature without its root trusted is untrusted", () => {
  const r = checkMcpbSignature(signed(zip, LEAF_P7), { roots: [] });
  assert.equal(r.signature.status, "untrusted");
});

test("a certificate made for websites, not code, is untrusted even under a trusted root", () => {
  const r = checkMcpbSignature(signed(zip, TLSLEAF_P7), { roots });
  assert.equal(r.signature.status, "untrusted");
  assert.match(r.signature.reason ?? "", /signing code/);
});

test("a self-signed RSA certificate is self-signed", () => {
  const r = checkMcpbSignature(signed(zip, SELF_P7), { roots });
  assert.equal(r.signature.status, "self-signed", r.signature.reason);
  assert.equal(r.signature.publisher, "Solo Dev");
});

test("one changed byte after signing makes it invalid", () => {
  const changed = Buffer.from(zip);
  changed[40] = changed[40]! ^ 1;
  const r = checkMcpbSignature(signed(changed, LEAF_P7), { roots });
  assert.equal(r.signature.status, "invalid");
  assert.match(r.signature.reason ?? "", /changed after/);
});

test("a damaged or garbled signature block is invalid, never a crash", () => {
  const good = signed(zip, LEAF_P7);
  // Wrong length field.
  const badLen = Buffer.from(good);
  badLen.writeUInt32LE(5, zip.length + 11);
  assert.equal(checkMcpbSignature(badLen, { roots }).signature.status, "invalid");
  // Garbage instead of DER.
  const garbage = signed(zip, Buffer.from("not a signature at all").toString("base64"));
  assert.equal(checkMcpbSignature(garbage, { roots }).signature.status, "invalid");
  // A truncated DER.
  const cut = signed(zip, Buffer.from(LEAF_P7, "base64").subarray(0, 300).toString("base64"));
  assert.equal(checkMcpbSignature(cut, { roots }).signature.status, "invalid");
});

test("splitSignature only takes a block that ends the file", () => {
  const withTail = Buffer.concat([signed(zip, LEAF_P7), Buffer.from("x")]);
  assert.equal(splitSignature(withTail).signature, undefined);
  assert.equal(splitSignature(signed(zip, LEAF_P7)).content.length, zip.length);
});

const chainRoots = [new X509Certificate(CHAIN_CA_PEM)];
const in2027 = Date.UTC(2027, 0, 1);

test("a certificate outside its dates is untrusted", () => {
  for (const now of [Date.UTC(2000, 0, 1), Date.UTC(2200, 0, 1)]) {
    const r = checkMcpbSignature(signed(zip, LEAF_P7), { roots, now });
    assert.equal(r.signature.status, "untrusted");
    assert.match(r.signature.reason ?? "", /expired or is not valid yet/);
  }
});

test("an intermediate must be in date and allow code signing", () => {
  const good = checkMcpbSignature(signed(zip, CHAIN_P7), { roots: chainRoots, now: in2027 });
  assert.equal(good.signature.status, "signed", good.signature.reason);
  for (const [p7, now] of [[CHAIN_P7, Date.UTC(2050, 0, 1)], [WEB_CHAIN_P7, in2027]] as const) {
    const r = checkMcpbSignature(signed(zip, p7), { roots: chainRoots, now });
    assert.equal(r.signature.status, "untrusted");
    assert.match(r.signature.reason ?? "", /in its chain/);
  }
});
