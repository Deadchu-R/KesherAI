/**
 * The publisher signature of a `.mcpb` / `.dxt` extension, read the way Claude Desktop and the official `mcpb sign` /
 * `mcpb verify` tools write it: a detached PKCS#7 (CMS) signature over the ZIP's bytes, appended after the ZIP as
 *
 *     "MCPB_SIG_V1" | length (4 bytes, little-endian) | PKCS#7 DER | "MCPB_SIG_END"
 *
 * Checked here with Node's own crypto, no new dependency: a small DER reader finds the signer's certificate, the
 * signed attributes and the signature; the `messageDigest` attribute must equal the bundle's hash, the signature must
 * verify with the certificate's key, and the certificate must chain to a root this computer trusts (the operating
 * system's store when Node can read it, else Node's bundled roots) and be meant for code signing. The certificates on
 * the way to the root must be within their dates, and an intermediate that names key usages must allow code signing.
 * Not checked: path length and name constraints, the signer's key usage bits, revocation, and trusted timestamps (so a
 * signature stops counting when its certificate expires).
 *
 * The result is shown on the extension card and its approval card; it never replaces the approval itself (a signed
 * bundle still runs only after the user approves exactly what it starts).
 */
import { createHash, verify as verifySignature, X509Certificate } from "node:crypto";
import * as tls from "node:tls";

const HEADER = Buffer.from("MCPB_SIG_V1", "utf8");
const FOOTER = Buffer.from("MCPB_SIG_END", "utf8");
/** A signature block larger than this is not a signature (real ones are a few KB with their certificates). */
const MAX_SIGNATURE = 256 * 1024;

/**
 * What the signature says about a bundle:
 * - `signed`: valid, and its certificate chains to a trusted root, is in date and is meant for code signing.
 * - `self-signed`: valid, signed by a certificate that vouches for itself (anyone can make one).
 * - `untrusted`: valid, but the certificate does not lead to a trusted root (or has expired, or is not for code signing).
 * - `invalid`: a signature is there but does not match the bundle (changed after signing) or cannot be read.
 * - `unsigned`: no signature.
 */
export type McpbSignatureStatus = "signed" | "self-signed" | "untrusted" | "invalid" | "unsigned";

/** The signature check's result, as saved with the extension and sent to the page (no certificate bytes). */
export interface McpbSignature {
  status: McpbSignatureStatus;
  /** The signer's name (its certificate's common name, else organisation). */
  publisher?: string;
  /** Who issued the signer's certificate. */
  issuer?: string;
  /** The certificate's dates, as ISO text. */
  validFrom?: string;
  validTo?: string;
  /** SHA-256 fingerprint of the signer's certificate (`AB:CD:…`), to compare with what the publisher shows. */
  fingerprint?: string;
  /** Why it is `invalid` or `untrusted`, in English for the log (the page words it in Hebrew and English itself). */
  reason?: string;
}

/**
 * Splits a bundle file into the ZIP and its signature block, like `mcpb`'s `extractSignatureBlock`.
 *
 * @param file - The whole `.mcpb` file.
 * @returns `content`: the bytes that were signed (the ZIP); `signature`: the PKCS#7 DER, when there is a well-formed
 *   block at the end; `broken`: a footer is there but the block around it is not well formed.
 */
export function splitSignature(file: Uint8Array): { content: Uint8Array; signature?: Uint8Array; broken?: boolean } {
  const buf = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  // The block ends the file; anything after the footer means this is not one.
  if (buf.length < HEADER.length + 4 + FOOTER.length || !buf.subarray(buf.length - FOOTER.length).equals(FOOTER)) return { content: file };
  const header = buf.lastIndexOf(HEADER, buf.length - FOOTER.length - 4);
  if (header < 0) return { content: file, broken: true };
  const length = buf.readUInt32LE(header + HEADER.length);
  const start = header + HEADER.length + 4;
  if (length === 0 || length > MAX_SIGNATURE || start + length !== buf.length - FOOTER.length) return { content: file, broken: true };
  return { content: file.subarray(0, header), signature: file.subarray(start, start + length) };
}

// --- A minimal DER reader (definite lengths only, which DER requires) ---

interface Der {
  tag: number;
  /** Where the element starts (its tag byte) and ends (after its content). */
  start: number;
  end: number;
  /** Where its content starts. */
  body: number;
}

class DerError extends Error {}

function readDer(buf: Buffer, at: number, limit = buf.length): Der {
  if (at + 2 > limit) throw new DerError("short");
  const tag = buf[at]!;
  if ((tag & 0x1f) === 0x1f) throw new DerError("long tag");
  let len = buf[at + 1]!;
  let body = at + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4 || body + n > limit) throw new DerError("bad length");
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[body + i]!;
    body += n;
  }
  const end = body + len;
  if (end > limit) throw new DerError("past the end");
  return { tag, start: at, end, body };
}

/** The elements inside a constructed element, in order. */
function children(buf: Buffer, el: Der): Der[] {
  const out: Der[] = [];
  for (let at = el.body; at < el.end; ) {
    const c = readDer(buf, at, el.end);
    out.push(c);
    at = c.end;
    if (out.length > 10_000) throw new DerError("too many");
  }
  return out;
}

function expect(el: Der | undefined, tag: number): Der {
  if (!el || el.tag !== tag) throw new DerError(`expected tag ${tag.toString(16)}`);
  return el;
}

/** An OBJECT IDENTIFIER as dotted text. */
function oid(buf: Buffer, el: Der): string {
  expect(el, 0x06);
  const bytes = buf.subarray(el.body, el.end);
  if (!bytes.length) throw new DerError("empty oid");
  const parts = [Math.min(2, Math.floor(bytes[0]! / 40)), bytes[0]! - Math.min(2, Math.floor(bytes[0]! / 40)) * 40];
  let v = 0;
  for (let i = 1; i < bytes.length; i++) {
    v = v * 128 + (bytes[i]! & 0x7f);
    if (!(bytes[i]! & 0x80)) {
      parts.push(v);
      v = 0;
    }
  }
  return parts.join(".");
}

const OID = {
  signedData: "1.2.840.113549.1.7.2",
  messageDigest: "1.2.840.113549.1.9.4",
  codeSigning: "1.3.6.1.5.5.7.3.3",
  anyEku: "2.5.29.37.0",
};
/** Digest algorithms a signature may use. SHA-1 is refused: collisions can be made. */
const DIGESTS: Record<string, string> = {
  "2.16.840.1.101.3.4.2.1": "sha256",
  "2.16.840.1.101.3.4.2.2": "sha384",
  "2.16.840.1.101.3.4.2.3": "sha512",
};

/** The parts of a PKCS#7 SignedData that the check needs. */
interface Parsed {
  certs: X509Certificate[];
  digest: string;
  /** The signed attributes, re-tagged as a SET (0x31): what the signature covers. */
  signedAttrs: Buffer;
  messageDigest: Buffer;
  signature: Buffer;
  /** The signer's serial number (hex, upper case, no leading zeros), to find its certificate. */
  serial: string;
}

function parse(der: Buffer): Parsed {
  const info = readDer(der, 0);
  if (info.end !== der.length) throw new DerError("trailing bytes");
  const [type, wrapped] = children(der, expect(info, 0x30));
  if (oid(der, type!) !== OID.signedData) throw new DerError("not signed data");
  const signed = expect(children(der, expect(wrapped, 0xa0))[0], 0x30);
  const parts = children(der, signed);
  const certs: X509Certificate[] = [];
  let signerInfos: Der | undefined;
  for (const p of parts.slice(3)) {
    if (p.tag === 0xa0) for (const c of children(der, p)) if (c.tag === 0x30) certs.push(new X509Certificate(der.subarray(c.start, c.end)));
    if (p.tag === 0x31) signerInfos = p;
  }
  const infos = children(der, expect(signerInfos, 0x31));
  if (infos.length !== 1) throw new DerError("expected one signer");
  const si = children(der, expect(infos[0], 0x30));
  const issuerSerial = children(der, expect(si[1], 0x30));
  const serialEl = expect(issuerSerial[1], 0x02);
  const serial = der.subarray(serialEl.body, serialEl.end).toString("hex").toUpperCase().replace(/^(00)+(?=.)/, "");
  const digest = DIGESTS[oid(der, children(der, expect(si[2], 0x30))[0]!)];
  if (!digest) throw new DerError("unsupported digest");
  const attrs = expect(si[3], 0xa0);
  let messageDigest: Buffer | undefined;
  for (const a of children(der, attrs)) {
    const [t, values] = children(der, expect(a, 0x30));
    if (oid(der, t!) !== OID.messageDigest) continue;
    const v = expect(children(der, expect(values, 0x31))[0], 0x04);
    messageDigest = der.subarray(v.body, v.end);
  }
  if (!messageDigest) throw new DerError("no message digest");
  const sig = expect(si[5], 0x04);
  const signedAttrs = Buffer.from(der.subarray(attrs.start, attrs.end));
  signedAttrs[0] = 0x31;
  return { certs, digest, signedAttrs, messageDigest, signature: der.subarray(sig.body, sig.end), serial };
}

/** The roots this computer trusts: the operating system's store where Node can read it, plus Node's bundled roots. */
function defaultRoots(): X509Certificate[] {
  const pems = new Set<string>(tls.rootCertificates);
  const get = (tls as { getCACertificates?: (type: string) => string[] }).getCACertificates;
  if (get) {
    try {
      for (const p of get("system")) pems.add(p);
    } catch {
      /* no system store here: the bundled roots stay */
    }
  }
  const out: X509Certificate[] = [];
  for (const p of pems) {
    try {
      out.push(new X509Certificate(p));
    } catch {
      /* skip a root Node cannot read */
    }
  }
  return out;
}

let cachedRoots: X509Certificate[] | undefined;

const selfIssued = (c: X509Certificate) => c.checkIssued(c) && c.verify(c.publicKey);

/** Finds who issued `cert` among `pool` (a CA whose key verifies it). */
function issuerIn(cert: X509Certificate, pool: readonly X509Certificate[]): X509Certificate | undefined {
  return pool.find((c) => c !== cert && c.ca && cert.checkIssued(c) && cert.verify(c.publicKey));
}

/** How the signer's certificate is trusted: `root` (chains to a trusted root), `self` or `none`. */
function trustOf(signer: X509Certificate, others: readonly X509Certificate[], roots: readonly X509Certificate[]): "root" | "self" | "none" {
  const isRoot = (c: X509Certificate) => roots.some((r) => r.fingerprint256 === c.fingerprint256);
  let cur = signer;
  for (let depth = 0; depth < 8; depth++) {
    if (isRoot(cur)) return "root";
    if (selfIssued(cur)) return cur === signer ? "self" : "none";
    const fromRoots = issuerIn(cur, roots);
    if (fromRoots) return "root";
    const next = issuerIn(cur, others);
    if (!next) return "none";
    cur = next;
  }
  return "none";
}

/** Whether `at` (ms) is within the certificate's dates; a date that cannot be read is not. */
const inDate = (c: X509Certificate, at: number) => new Date(c.validFrom).getTime() <= at && at <= new Date(c.validTo).getTime();

/** Whether the certificate may be used for signing code: it names no extended key usage, or one that allows it. */
function forCode(c: X509Certificate): boolean {
  const eku = c.keyUsage;
  return !eku || eku.includes(OID.codeSigning) || eku.includes(OID.anyEku);
}

/** Reads one field (`CN`, `O`) from a certificate's subject or issuer text. */
function field(dn: string, key: string): string | undefined {
  for (const line of dn.split("\n")) if (line.startsWith(`${key}=`)) return line.slice(key.length + 1).trim() || undefined;
  return undefined;
}

const iso = (d: string) => {
  const t = new Date(d);
  return Number.isNaN(t.getTime()) ? undefined : t.toISOString();
};

/**
 * Checks the signature of a `.mcpb` file.
 *
 * @param file - The whole file, as downloaded or picked.
 * @param opts - `roots`: the trusted roots (tests pass their own; default the computer's store and Node's roots);
 *   `now`: the time the certificates' dates are checked at, in ms (default the clock).
 * @returns `content`: the ZIP to unpack (the file without its signature block), and what the signature says.
 */
export function checkMcpbSignature(file: Uint8Array, opts: { roots?: readonly X509Certificate[]; now?: number } = {}): { content: Uint8Array; signature: McpbSignature } {
  const { content, signature, broken } = splitSignature(file);
  if (broken) return { content, signature: { status: "invalid", reason: "The signature block at the end of the file is damaged." } };
  if (!signature) return { content, signature: { status: "unsigned" } };
  let p: Parsed;
  try {
    p = parse(Buffer.from(signature.buffer, signature.byteOffset, signature.byteLength));
  } catch (e) {
    return { content, signature: { status: "invalid", reason: `The signature cannot be read (${e instanceof DerError ? e.message : "bad certificate"}).` } };
  }
  const signer = p.certs.find((c) => c.serialNumber.toUpperCase().replace(/^(00)+(?=.)/, "") === p.serial) ?? p.certs[0];
  if (!signer) return { content, signature: { status: "invalid", reason: "The signature carries no certificate." } };
  const about: McpbSignature = {
    status: "invalid",
    ...((field(signer.subject, "CN") ?? field(signer.subject, "O")) ? { publisher: field(signer.subject, "CN") ?? field(signer.subject, "O") } : {}),
    ...((field(signer.issuer, "CN") ?? field(signer.issuer, "O")) ? { issuer: field(signer.issuer, "CN") ?? field(signer.issuer, "O") } : {}),
    ...(iso(signer.validFrom) ? { validFrom: iso(signer.validFrom) } : {}),
    ...(iso(signer.validTo) ? { validTo: iso(signer.validTo) } : {}),
    fingerprint: signer.fingerprint256,
  };
  const hash = createHash(p.digest).update(content).digest();
  if (!hash.equals(p.messageDigest)) return { content, signature: { ...about, reason: "The bundle was changed after it was signed." } };
  let ok = false;
  try {
    ok = verifySignature(p.digest, p.signedAttrs, signer.publicKey, p.signature);
  } catch {
    ok = false;
  }
  if (!ok) return { content, signature: { ...about, reason: "The signature does not match its certificate." } };
  const roots = opts.roots ?? (cachedRoots ??= defaultRoots());
  const trust = trustOf(signer, p.certs, roots);
  if (trust === "self") return { content, signature: { ...about, status: "self-signed" } };
  if (trust === "none") return { content, signature: { ...about, status: "untrusted", reason: "The certificate does not lead to a root this computer trusts." } };
  if (!forCode(signer)) return { content, signature: { ...about, status: "untrusted", reason: "The certificate is not meant for signing code." } };
  const at = opts.now ?? Date.now();
  if (!inDate(signer, at)) return { content, signature: { ...about, status: "untrusted", reason: "The certificate has expired or is not valid yet." } };
  // The same walk again, with only the certificates that may carry trust today.
  const intermediates = p.certs.filter((c) => inDate(c, at) && forCode(c));
  if (trustOf(signer, intermediates, roots.filter((c) => inDate(c, at))) !== "root") {
    return { content, signature: { ...about, status: "untrusted", reason: "A certificate in its chain has expired, is not valid yet, or is not meant for signing code." } };
  }
  return { content, signature: { ...about, status: "signed" } };
}
