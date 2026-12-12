/**
 * OS-native credential storage for the pairing keys `device-keys.ts` issues (docs/RESEARCH_LOG.md item 19, "Storage"):
 * every secret is sealed through the system's own protection — Electron's safeStorage (DPAPI on Windows, the Keychain
 * on macOS) when the desktop app gives the server its SecretBox, a key file beside the data folder in a headless run
 * (secret-file.ts) — and kept in its own file. No plaintext secret is ever written to disk.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { sealText, unsealText } from "./config.js";

/** The store's file as a record: id → sealed secret. */
type Stored = Record<string, string>;

/**
 * Reads the store, tolerating a missing or unreadable file (nothing has been saved yet).
 *
 * @param file - Where the store lives.
 * @returns What it holds, by id.
 */
async function readStore(file: string): Promise<Stored> {
  const raw = await readFile(file, "utf8").catch(() => "");
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Stored) : {};
  } catch {
    return {};
  }
}

/**
 * Writes the store the way config.ts writes the config: an atomic write, owner-only permissions, sealed values only.
 *
 * @param file - Where the store lives.
 * @param all - What it should hold after the change.
 */
async function writeStore(file: string, all: Stored): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, file);
}

/**
 * Saves a secret under `id` in the store, sealed with the system's protection.
 *
 * @param file - Where the store lives (e.g. `<data>/credentials.json`).
 * @param id - What the secret belongs to (a device key's id).
 * @param secret - The secret to keep.
 * @throws When no SecretBox is set: `sealText` would keep the secret as it is, and this store never writes plaintext.
 */
export async function saveSecret(file: string, id: string, secret: string): Promise<void> {
  const sealed = sealText(secret);
  if (sealed === secret) throw new Error("No system protection is set; refusing to store a credential in plaintext.");
  const all = await readStore(file);
  all[id] = sealed;
  await writeStore(file, all);
}

/**
 * Retrieves the secret saved under `id`, unsealed with the same protection it was saved with.
 *
 * @param file - Where the store lives.
 * @param id - What the secret belongs to.
 * @returns The secret, or undefined when there is none.
 */
export async function loadSecret(file: string, id: string): Promise<string | undefined> {
  const all = await readStore(file);
  const value = all[id];
  return typeof value === "string" ? unsealText(value) : undefined;
}

/**
 * Forgets the secret saved under `id` (a device the owner removed).
 *
 * @param file - Where the store lives.
 * @param id - What the secret belongs to.
 */
export async function deleteSecret(file: string, id: string): Promise<void> {
  const all = await readStore(file);
  if (!(id in all)) return;
  delete all[id];
  await writeStore(file, all);
}
