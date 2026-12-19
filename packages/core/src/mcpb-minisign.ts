/**
 * A Minisign (Ed25519) signature for a `.mcpb` / `.dxt` extension, the lighter alternative to the PKCS#7 block that
 * `mcpb sign` appends. The publisher ships a detached `.minisig` file and its public key (the `RW…` line); both come
 * with the install request, and the check runs on the file's bytes before anything is unpacked.
 *
 * Formats (from minisign's own documentation), checked with Node's crypto, no new dependency:
 *
 *     public key:  base64("Ed" | key id (8 bytes) | Ed25519 public key (32 bytes))
 *     .minisig:    untrusted comment: …
 *                  base64("Ed" or "ED" | key id (8) | signature (64))   "ED": the signature is over BLAKE2b-512(file)
 *                  trusted comment: …
 *                  base64(global signature (64))                         over signature (64) | trusted comment
 *
 * A valid signature from a key KesherAI trusts is `signed`; valid but from another key is `untrusted` (anyone can make
 * a key); a signature that does not match is `invalid`, and the install refuses it.
 */
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import type { McpbSignature } from "./mcpb-signature.js";

/** A Minisign public key, read from its text. */
export interface MinisignKey {
  /** The key id, as minisign prints it (16 hex digits, upper case, the bytes in reverse order). */
  id: string;
  key: KeyObject;
}

/** A `.minisig` file, read from its text. */
export interface MinisignSignature {
  /** `true` when the signature is over BLAKE2b-512 of the file (`ED`, minisign's default since 0.10). */
  prehashed: boolean;
  id: string;
  signature: Buffer;
  trustedComment: string;
  globalSignature: Buffer;
}

/** A Minisign key or signature that cannot be read. */
export class MinisignError extends Error {}

const keyIdText = (b: Buffer) => Buffer.from(b).reverse().toString("hex").toUpperCase();

function base64Exact(text: string, size: number, what: string): Buffer {
  const t = text.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(t)) throw new MinisignError(`The ${what} is not base64.`);
  const b = Buffer.from(t, "base64");
  if (b.length !== size) throw new MinisignError(`The ${what} has the wrong length.`);
  return b;
}

/**
 * Reads a Minisign public key: the `RW…` line alone, or a `minisign.pub` file (an `untrusted comment:` line, then it).
 *
 * @param text - The key's text.
 * @returns The key id and the Ed25519 key.
 * @throws {MinisignError} When it is not a Minisign Ed25519 public key.
 */
export function parseMinisignKey(text: string): MinisignKey {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("untrusted comment:"));
  if (lines.length !== 1) throw new MinisignError("The public key should be one line.");
  const b = base64Exact(lines[0]!, 42, "public key");
  if (b.subarray(0, 2).toString("latin1") !== "Ed") throw new MinisignError("The public key is not an Ed25519 Minisign key.");
  const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: b.subarray(10).toString("base64url") }, format: "jwk" });
  return { id: keyIdText(b.subarray(2, 10)), key };
}

/**
 * Reads a `.minisig` file.
 *
 * @param text - The file's text (four lines).
 * @returns Its parts.
 * @throws {MinisignError} When it is not a Minisign signature.
 */
export function parseMinisig(text: string): MinisignSignature {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length !== 4 || !lines[0]!.startsWith("untrusted comment:") || !lines[2]!.startsWith("trusted comment: ")) {
    throw new MinisignError("The signature file is not in Minisign's format.");
  }
  const sig = base64Exact(lines[1]!, 74, "signature");
  const alg = sig.subarray(0, 2).toString("latin1");
  if (alg !== "Ed" && alg !== "ED") throw new MinisignError("The signature is not Ed25519.");
  return {
    prehashed: alg === "ED",
    id: keyIdText(sig.subarray(2, 10)),
    signature: sig.subarray(10),
    trustedComment: lines[2]!.slice("trusted comment: ".length),
    globalSignature: base64Exact(lines[3]!, 64, "global signature"),
  };
}

const ed25519 = (data: Uint8Array, key: KeyObject, sig: Uint8Array) => {
  try {
    return verify(null, data, key, sig);
  } catch {
    return false;
  }
};

/**
 * Checks a `.mcpb` file against its Minisign signature.
 *
 * @param file - The whole file, exactly as it was signed.
 * @param minisig - The `.minisig` file's text.
 * @param publicKey - The publisher's public key (the `RW…` line or `minisign.pub`).
 * @param trusted - Public keys KesherAI trusts (the same text forms); a valid signature by one of them is `signed`.
 * @returns What the signature says (`method: "minisign"`; `fingerprint` is the key id).
 */
export function checkMinisign(file: Uint8Array, minisig: string, publicKey: string, trusted: readonly string[] = []): McpbSignature {
  let sig: MinisignSignature;
  let pk: MinisignKey;
  try {
    sig = parseMinisig(minisig);
    pk = parseMinisignKey(publicKey);
  } catch (e) {
    return { method: "minisign", status: "invalid", reason: e instanceof MinisignError ? e.message : "The signature cannot be read." };
  }
  const about: McpbSignature = { method: "minisign", status: "invalid", fingerprint: pk.id, ...(sig.trustedComment ? { publisher: sig.trustedComment.slice(0, 200) } : {}) };
  if (sig.id !== pk.id) return { ...about, reason: "The signature was made with another key." };
  const signed = sig.prehashed ? createHash("blake2b512").update(file).digest() : file;
  if (!ed25519(signed, pk.key, sig.signature)) return { ...about, reason: "The bundle was changed after it was signed." };
  // The trusted comment is signed too; without this check anyone could rewrite it.
  if (!ed25519(Buffer.concat([sig.signature, Buffer.from(sig.trustedComment, "utf8")]), pk.key, sig.globalSignature)) {
    return { ...about, reason: "The signature's trusted comment was changed." };
  }
  const known = trusted.some((t) => {
    try {
      const k = parseMinisignKey(t);
      return k.id === pk.id && k.key.equals(pk.key);
    } catch {
      return false;
    }
  });
  return known ? { ...about, status: "signed" } : { ...about, status: "untrusted", reason: "The key is not one KesherAI trusts." };
}
