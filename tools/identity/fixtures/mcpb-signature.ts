/** Golden cases for mcpb_signature.rs (CX2.4): mcpb-signature.ts, with the made-up test certificates of its own test. */
import { X509Certificate } from "node:crypto";
import { checkMcpbSignature, splitSignature } from "../../../packages/core/src/mcpb-signature.js";
import { B_ZIP, CA_PEM, CHAIN_CA_PEM, CHAIN_P7, LEAF_P7, SELF_P7, TLSLEAF_P7, WEB_CHAIN_P7 } from "../../../packages/core/src/mcpb-signature.fixture.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });
const root = new X509Certificate(CA_PEM);
add("root", null, root.raw.toString("base64"));
// A fixed time, so that the recorded answers do not change with the calendar.
const now = Date.UTC(2027, 0, 1);

const zip = Buffer.from(B_ZIP, "base64");
const block = (content: Uint8Array, sig: Uint8Array, length = sig.length) => {
  const len = Buffer.alloc(4);
  len.writeUInt32LE(length, 0);
  return Buffer.concat([content, Buffer.from("MCPB_SIG_V1"), len, sig, Buffer.from("MCPB_SIG_END")]);
};
const check = (file: Buffer, trusted: boolean, at = now, ca = root) => {
  const r = checkMcpbSignature(file, { roots: trusted ? [ca] : [], now: at });
  add("check", { file: file.toString("base64"), trusted, now: at, ...(ca === root ? {} : { ca: ca.raw.toString("base64") }) }, { content: r.content.length, signature: r.signature });
};

const changed = Buffer.from(zip);
changed[40] = changed[40]! ^ 1;
for (const p7 of [LEAF_P7, SELF_P7, TLSLEAF_P7]) {
  const sig = Buffer.from(p7, "base64");
  for (const trusted of [true, false]) check(block(zip, sig), trusted);
  check(block(changed, sig), true);
  // One byte changed every few bytes of the signature: each must be refused alike, never trusted.
  for (let at = 0; at < sig.length; at += 23) {
    const bad = Buffer.from(sig);
    bad[at] = bad[at]! ^ 0x55;
    check(block(zip, bad), true);
  }
  check(block(zip, sig, sig.length - 1), true);
  check(block(zip, sig.subarray(0, sig.length - 7)), true);
  check(block(zip, Buffer.concat([sig, Buffer.from([0])])), true);
}
for (const file of [zip, block(zip, Buffer.alloc(0)), block(zip, Buffer.from("not der")), Buffer.from("MCPB_SIG_END"), Buffer.concat([zip, Buffer.from("MCPB_SIG_END")]), Buffer.concat([block(zip, Buffer.from("x")), Buffer.from("tail")]), Buffer.from("MCPB_SIG_V1MCPB_SIG_END")]) {
  check(file, true);
  const s = splitSignature(file);
  add("split", file.toString("base64"), { content: s.content.length, signature: s.signature?.length ?? null, broken: s.broken === true });
}

// Dates: of the signer, of an intermediate, and an intermediate meant for websites.
const chain = new X509Certificate(CHAIN_CA_PEM);
for (const at of [Date.UTC(2000, 0, 1), Date.UTC(2200, 0, 1)]) check(block(zip, Buffer.from(LEAF_P7, "base64")), true, at);
for (const at of [now, Date.UTC(2050, 0, 1)]) check(block(zip, Buffer.from(CHAIN_P7, "base64")), true, at, chain);
check(block(zip, Buffer.from(WEB_CHAIN_P7, "base64")), true, now, chain);

writeGolden("mcpb-signature", cases);
