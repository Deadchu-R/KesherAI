import { createHash, createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import { compareVersions } from "./updates.js";

/**
 * The manifest of "updates in parts" (WORK_LIST "Updates in parts", r-20261126-04): instead of the whole ~121 MB
 * installer, a release also publishes small signed bundles (the server `core`, the web interface `ui`) and one
 * `manifest.json` that lists them. The app downloads only the parts whose hash changed and swaps them in.
 *
 * This file is the pure half: building the manifest (CI), signing and verifying it with Ed25519 (the key is kept in
 * GitHub's secrets, the public key ships in the app), and choosing the parts that changed. No network, no disk, so
 * every rule is tested. The downloader and the atomic swap come later (apps/desktop `parts-update.ts`).
 *
 * Security: a manifest is trusted only when its detached signature verifies against the public key built into the
 * app; a part is trusted only when its bytes match the signed sha256 and size. Names are a fixed short list of
 * lowercase words, so a manifest can never point at a path outside the parts folder.
 */

/** The parts a release may carry. Native modules stay in the shell, so they are not here. */
export const PART_NAMES = ["core", "ui"] as const;
/** The name of one part. */
export type PartName = (typeof PART_NAMES)[number];

/** One part of a release. */
export interface ManifestPart {
  name: PartName;
  /** File name beside the manifest, e.g. `core-0.7.1.zip`. */
  file: string;
  /** Lowercase hex sha256 of the file. */
  sha256: string;
  /** Size of the file in bytes. */
  size: number;
}

/** The signed list of a release's parts. */
export interface PartsManifest {
  /** Format number, so an old app can refuse a manifest it does not understand. */
  format: 1;
  /** The release version, e.g. `0.7.1`. */
  version: string;
  /** The oldest shell (desktop app) version that can load these parts. */
  minShell: string;
  parts: ManifestPart[];
}

const VERSION = /^\d+\.\d+\.\d+$/;
const SHA256 = /^[0-9a-f]{64}$/;
const FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.zip$/;

/** The biggest single part a manifest may name (the whole installer is about 120 MB); stops a signed-but-absurd size. */
export const MAX_PART_BYTES = 600 * 1024 * 1024;

/** @returns The lowercase hex sha256 of some bytes. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Builds the manifest from the packed parts.
 * @param version - The release version.
 * @param minShell - The oldest compatible shell version.
 * @param files - Each part's file name and bytes.
 * @throws When a version or file name is malformed, or a part is given twice.
 */
export function buildManifest(version: string, minShell: string, files: Array<{ name: PartName; file: string; bytes: Uint8Array }>): PartsManifest {
  const manifest: PartsManifest = {
    format: 1,
    version,
    minShell,
    parts: files.map((f) => ({ name: f.name, file: f.file, sha256: sha256Hex(f.bytes), size: f.bytes.length })),
  };
  const problem = manifestProblem(manifest);
  if (problem) throw new Error(problem);
  return manifest;
}

/** @returns Why a manifest is not usable, or undefined when it is well formed. */
export function manifestProblem(m: unknown): string | undefined {
  const x = m as Partial<PartsManifest> | null;
  if (!x || typeof x !== "object") return "not an object";
  if (x.format !== 1) return "unknown format";
  if (typeof x.version !== "string" || !VERSION.test(x.version)) return "bad version";
  if (typeof x.minShell !== "string" || !VERSION.test(x.minShell)) return "bad minShell";
  if (!Array.isArray(x.parts) || x.parts.length === 0) return "no parts";
  const seen = new Set<string>();
  for (const p of x.parts) {
    if (!p || !PART_NAMES.includes(p.name)) return "unknown part name";
    if (seen.has(p.name)) return `part ${p.name} twice`;
    seen.add(p.name);
    if (typeof p.file !== "string" || !FILE.test(p.file)) return `bad file name for ${p.name}`;
    if (typeof p.sha256 !== "string" || !SHA256.test(p.sha256)) return `bad sha256 for ${p.name}`;
    if (!Number.isSafeInteger(p.size) || p.size <= 0 || p.size > MAX_PART_BYTES) return `bad size for ${p.name}`;
  }
  return undefined;
}

/**
 * The exact bytes that are signed: the manifest with its keys in a fixed order, so signer and verifier agree even
 * when a tool re-orders the JSON file.
 */
export function canonicalManifest(m: PartsManifest): string {
  return JSON.stringify({
    format: m.format,
    version: m.version,
    minShell: m.minShell,
    parts: m.parts.map((p) => ({ name: p.name, file: p.file, sha256: p.sha256, size: p.size })),
  });
}

/** Wraps a raw 32-byte Ed25519 value in the DER envelope node:crypto reads. */
const PRIVATE_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const PUBLIC_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/**
 * Turns a raw 32-byte Ed25519 seed into a node:crypto private key (shared with capability-gateway.ts).
 * @param seed - The raw 32-byte seed.
 * @returns The private key object.
 * @throws Error when the seed is not 32 bytes.
 */
export function ed25519PrivateKey(seed: Uint8Array): KeyObject {
  if (seed.length !== 32) throw new Error("an Ed25519 seed must be 32 bytes");
  return createPrivateKey({ key: Buffer.concat([PRIVATE_PREFIX, seed]), format: "der", type: "pkcs8" });
}

/**
 * Turns a raw 32-byte Ed25519 public key into a node:crypto public key (shared with capability-gateway.ts).
 * @param raw - The raw 32-byte public key.
 * @returns The public key object.
 * @throws Error when the key is not 32 bytes.
 */
export function ed25519PublicKey(raw: Uint8Array): KeyObject {
  if (raw.length !== 32) throw new Error("an Ed25519 public key must be 32 bytes");
  return createPublicKey({ key: Buffer.concat([PUBLIC_PREFIX, raw]), format: "der", type: "spki" });
}

/**
 * Signs a manifest.
 * @param m - The manifest.
 * @param privateKeyBase64 - The raw 32-byte Ed25519 seed, base64 (the CI secret).
 * @returns The detached signature, base64.
 */
export function signManifest(m: PartsManifest, privateKeyBase64: string): string {
  const seed = Buffer.from(privateKeyBase64, "base64");
  if (seed.length !== 32) throw new Error("the signing key must be a 32-byte Ed25519 seed (base64)");
  const key = ed25519PrivateKey(seed);
  return sign(null, Buffer.from(canonicalManifest(m)), key).toString("base64");
}

/**
 * Checks a manifest and its signature.
 * @param manifestJson - The text of `manifest.json` as downloaded.
 * @param signatureBase64 - The detached signature, base64.
 * @param publicKeyBase64 - The raw 32-byte Ed25519 public key, base64 (built into the app).
 * @returns The manifest when it is well formed and genuine, otherwise undefined. Never throws on bad input.
 */
export function verifyManifest(manifestJson: string, signatureBase64: string, publicKeyBase64: string): PartsManifest | undefined {
  try {
    const m = JSON.parse(manifestJson) as PartsManifest;
    if (manifestProblem(m)) return undefined;
    const raw = Buffer.from(publicKeyBase64, "base64");
    if (raw.length !== 32) return undefined;
    const key = ed25519PublicKey(raw);
    return verify(null, Buffer.from(canonicalManifest(m)), key, Buffer.from(signatureBase64, "base64")) ? m : undefined;
  } catch {
    return undefined;
  }
}

/** @returns True when downloaded bytes are exactly the part the manifest promised. */
export function partMatches(part: ManifestPart, bytes: Uint8Array): boolean {
  return bytes.length === part.size && sha256Hex(bytes) === part.sha256;
}

/** What the updater knows about the running app (the input of {@link planPartsUpdate} and {@link vetManifest}). */
export interface InstalledParts {
  /** The running release version. */
  version: string;
  /** The desktop shell's version. */
  shell: string;
  /** The sha256 of each installed part (missing = unknown). */
  hashes: Partial<Record<PartName, string>>;
}

/** The answer of {@link vetManifest}. */
export type ManifestVerdict =
  | { ok: true; manifest: PartsManifest; plan: PartsPlan }
  | { ok: false; reason: "unverified" }
  /** A genuine, signed manifest of a release older than the installed one (or than the highest ever accepted): a downgrade. */
  | { ok: false; reason: "rollback"; version: string; floor: string };

/**
 * The anti-rollback gate for the parts updater: a signed manifest is old news for ever, and an attacker who can serve
 * files (a hijacked release asset, a mirror) could otherwise replay an old but genuine manifest whose parts have known
 * holes. The manifest must verify, and its version may not be older than the installed version nor than `floor`, the
 * highest version this app ever accepted (kept by the updater, see parts-floor.ts, so it also holds after a rollback
 * of the installer). The same version is not a rollback; it just plans nothing new.
 *
 * @param manifestJson - The text of `manifest.json` as downloaded.
 * @param signatureBase64 - The detached signature, base64.
 * @param publicKeyBase64 - The raw 32-byte Ed25519 public key built into the app.
 * @param installed - What runs now.
 * @param floor - The highest manifest version accepted before (absent: only the installed version counts).
 */
export function vetManifest(manifestJson: string, signatureBase64: string, publicKeyBase64: string, installed: InstalledParts, floor?: string): ManifestVerdict {
  const manifest = verifyManifest(manifestJson, signatureBase64, publicKeyBase64);
  if (!manifest) return { ok: false, reason: "unverified" };
  const high = floor && VERSION.test(floor) && compareVersions(floor, installed.version) > 0 ? floor : installed.version;
  if (compareVersions(manifest.version, high) < 0) return { ok: false, reason: "rollback", version: manifest.version, floor: high };
  return { ok: true, manifest, plan: planPartsUpdate(manifest, installed) };
}

/**
 * The floor to keep after a manifest was accepted: never lower than before, so it only ever rises.
 *
 * @param floor - The floor kept so far (absent: none).
 * @param accepted - The version of the manifest just accepted.
 */
export function raisedFloor(floor: string | undefined, accepted: string): string {
  return floor && VERSION.test(floor) && compareVersions(floor, accepted) > 0 ? floor : accepted;
}

/** What the updater should do with a manifest. */
export interface PartsPlan {
  /** `parts`: download these; `installer`: the shell is too old, use the full installer; `none`: nothing newer. */
  action: "parts" | "installer" | "none";
  /** The parts whose hash differs from the installed ones (with `action: "parts"`). */
  changed: ManifestPart[];
}

/**
 * Decides what to download.
 * @param m - A verified manifest.
 * @param installed - The running version, the shell version and the sha256 of each installed part (missing = unknown).
 */
export function planPartsUpdate(m: PartsManifest, installed: InstalledParts): PartsPlan {
  if (compareVersions(m.version, installed.version) <= 0) return { action: "none", changed: [] };
  if (compareVersions(installed.shell, m.minShell) < 0) return { action: "installer", changed: [] };
  const changed = m.parts.filter((p) => installed.hashes[p.name] !== p.sha256);
  return changed.length ? { action: "parts", changed } : { action: "none", changed: [] };
}
