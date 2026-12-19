/**
 * Keys at rest (audit S2) when the server runs in its own process.
 *
 * The core's secret box is synchronous (config.ts `SecretBox`), but Electron's safeStorage exists only in the window
 * process, and a message to it is never synchronous. So:
 * - The window process keeps one random 32-byte key, itself sealed with safeStorage (DPAPI, Keychain) in
 *   `<data>/server-key.sealed`, and hands it to the server process at start (over the message channel, never in a file
 *   or an argument).
 * - The server process seals new secrets with that key (AES-256-GCM, prefix `k1:`).
 * - Secrets sealed earlier with safeStorage are read through a table the window process opened for it at start
 *   ({@link sealedBlobs} finds them in the files that hold secrets).
 * - The window process (when the server runs inside it, or the fallback) reads both kinds and keeps writing
 *   safeStorage's, so an older version of the app still reads what it wrote.
 *
 * No Electron import here.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** The core's box (config.ts SecretBox). */
export interface Box {
  seal(text: string): string;
  unseal(text: string): string;
}

/** The prefix of a text sealed with the server key. */
export const KEY_TAG = "k1:";
/** The file (in the data folder) with the server key, sealed by safeStorage. */
export const SERVER_KEY_FILE = "server-key.sealed";

/**
 * Seals a text with the server key.
 *
 * @param key - 32 bytes.
 * @param text - The secret.
 * @returns `k1:` and base64 of nonce, tag and cipher text.
 */
export function keySeal(key: Uint8Array, text: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return KEY_TAG + Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}

/**
 * Opens a text sealed by {@link keySeal}.
 *
 * @param key - 32 bytes.
 * @param text - The sealed text, with its `k1:` prefix.
 * @returns The secret.
 * @throws When the text was not sealed with this key, or was changed.
 */
export function keyUnseal(key: Uint8Array, text: string): string {
  if (!text.startsWith(KEY_TAG)) throw new Error("Not sealed with the server key.");
  const raw = Buffer.from(text.slice(KEY_TAG.length), "base64");
  const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12), { authTagLength: 16 });
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}

/**
 * A box that reads both kinds of sealed text.
 *
 * @param o.key - The server key (both processes have it), or undefined when this run has none.
 * @param o.legacySeal - safeStorage's seal (the window process); without it new secrets use the server key.
 * @param o.legacyUnseal - Opens a safeStorage text: safeStorage itself in the window process, the table in the server process.
 * @returns The box.
 */
export function hybridBox(o: { key?: Uint8Array; legacySeal?: (t: string) => string; legacyUnseal: (t: string) => string }): Box {
  return {
    seal: (text) => {
      if (o.legacySeal) return o.legacySeal(text);
      if (!o.key) throw new Error("No key to seal with.");
      return keySeal(o.key, text);
    },
    unseal: (text) => {
      if (text.startsWith(KEY_TAG)) {
        if (!o.key) throw new Error("Sealed with the server key, which this run does not have.");
        return keyUnseal(o.key, text);
      }
      return o.legacyUnseal(text);
    },
  };
}

/**
 * The largest blob Windows Credential Manager keeps (CRED_MAX_CREDENTIAL_BLOB_SIZE); a bigger one fails with error
 * 1783. Secrets never go there whole: only the 32-byte server key is sealed by the system (envelope encryption), and
 * safeStorage on Windows is DPAPI, which has no such limit.
 */
export const OS_STORE_LIMIT = 2560;

/** Linux safeStorage backends that do not really encrypt (a fixed, public password), so they are refused. */
const WEAK_LINUX_BACKENDS = new Set(["basic_text", "unknown"]);

/**
 * Whether the system's secret sealing (safeStorage) may be trusted with secrets.
 *
 * @param o.platform - `process.platform`.
 * @param o.available - `safeStorage.isEncryptionAvailable()`.
 * @param o.backend - On Linux, `safeStorage.getSelectedStorageBackend()` (e.g. `gnome_libsecret`, `kwallet5`, `basic_text`).
 * @returns False when sealing is missing, or on Linux without a real keyring (`basic_text`).
 */
export function osSealUsable(o: { platform: string; available: boolean; backend?: string }): boolean {
  if (!o.available) return false;
  if (o.platform !== "linux") return true;
  return !!o.backend && !WEAK_LINUX_BACKENDS.has(o.backend);
}

/** The core's prefix for a sealed secret (config.ts SEALED). */
const SEALED = "enc:v1:";
/** A safeStorage text inside a file (base64 after the core's prefix). */
const BLOB = /enc:v1:([A-Za-z0-9+/=]{16,})/g;

/**
 * The safeStorage texts in a file's content (not the server key's, which the server process opens itself).
 *
 * @param text - A file's content.
 * @returns The base64 texts, as the core gives them to `unseal`.
 */
export function blobsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(BLOB)) out.add(m[1]!);
  return [...out];
}

/**
 * Every safeStorage text in the files that hold secrets: config.json, mcp-auth.json, each extension's
 * extension.json and the Claude plugins' state.json. Read in the server process (off the window process).
 *
 * @param root - The data folder.
 * @param read - Reads a file (tests pass their own).
 * @param list - Lists a folder's sub-folders.
 * @returns The base64 texts (no duplicates).
 */
export async function sealedBlobs(
  root: string,
  read: (file: string) => Promise<string> = (f) => readFile(f, "utf8"),
  list: (dir: string) => Promise<string[]> = async (d) => (await readdir(d, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name),
): Promise<string[]> {
  const files = [join(root, "config.json"), join(root, "mcp-auth.json"), join(root, "claude-plugins", "state.json")];
  const ext = await list(join(root, "extensions")).catch(() => [] as string[]);
  for (const id of ext) files.push(join(root, "extensions", id, "extension.json"));
  const out = new Set<string>();
  for (const f of files) {
    const text = await read(f).catch(() => "");
    if (!text.includes(SEALED)) continue;
    for (const b of blobsIn(text)) out.add(b);
  }
  return [...out];
}
