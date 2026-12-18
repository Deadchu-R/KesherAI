/**
 * Whether the system's own protection for secrets (Electron's safeStorage) can be trusted on this computer, and what
 * to do when it cannot (r-20261215-39).
 *
 * - Windows: safeStorage is DPAPI. Secrets go to our own files (sealed blobs in config.json, mcp-auth.json and the
 *   server key file), never to the Credential Manager, so there is no 2,560-byte limit on a token.
 * - macOS: safeStorage's key lives in the Keychain, tied to the app's code signature. When the signature changes
 *   (a new certificate), the Keychain may refuse the old item; the server key file is then kept aside, never thrown
 *   away, so a later start that has access again gets it back ({@link keyFiles}).
 * - Linux: safeStorage needs the Secret Service (GNOME Keyring, KWallet). Without one, Electron falls back to
 *   "basic_text", a fixed password anyone can read, while still reporting that encryption is available. That is not
 *   protection: here it fails closed, secrets are not written to disk at all ({@link refusingBox}).
 *
 * No Electron import here (tests).
 */

/** Electron's Linux backends that are a real keyring (safeStorage.getSelectedStorageBackend()). */
export const LINUX_KEYRINGS: ReadonlySet<string> = new Set(["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"]);

/** What the system's protection allows. */
export type SealingVerdict =
  | { ok: true }
  /** `failClosed`: secrets must not be written at all (instead of the key file next to the data folder). */
  | { ok: false; failClosed: boolean; reason: string };

/**
 * Decides whether safeStorage protects secrets here.
 *
 * @param o.platform - process.platform.
 * @param o.available - safeStorage.isEncryptionAvailable().
 * @param o.backend - On Linux, safeStorage.getSelectedStorageBackend().
 * @returns ok, or why not and whether to refuse saving secrets.
 */
export function sealingVerdict(o: { platform: string; available: boolean; backend?: string }): SealingVerdict {
  if (o.platform === "linux") {
    if (o.available && o.backend && LINUX_KEYRINGS.has(o.backend)) return { ok: true };
    return {
      ok: false,
      failClosed: true,
      reason: `No system keyring (Secret Service) was found${o.backend ? ` (backend: ${o.backend})` : ""}, so keys and sign-ins are not saved. Install and unlock GNOME Keyring or KWallet, then restart.`,
    };
  }
  if (o.available) return { ok: true };
  return { ok: false, failClosed: false, reason: "The system's protection for secrets is not available." };
}

/** The core's box (config.ts SecretBox), with its fail-closed mark. */
export interface RefusingBox {
  seal(text: string): string;
  unseal(text: string): string;
  refuses: string;
}

/**
 * A box that never writes a secret: the core then leaves secrets out of every file (they last until the app closes).
 *
 * @param reason - Why (shown in the log).
 * @param legacyUnseal - Opens secrets sealed earlier, so this run can still use them once; without it they stay unread.
 * @returns The box.
 */
export function refusingBox(reason: string, legacyUnseal?: (text: string) => string): RefusingBox {
  return {
    refuses: reason,
    seal: () => {
      throw new Error(reason);
    },
    unseal: (text) => {
      if (!legacyUnseal) throw new Error(reason);
      return legacyUnseal(text);
    },
  };
}

/**
 * The server key file and where an unreadable one is kept aside, oldest last: the key is read from the first file that
 * opens, so a key set aside after a code-signing change (macOS) comes back once the Keychain allows it again.
 *
 * @param file - The server key file.
 * @returns The files to try, in order.
 */
export function keyFiles(file: string): string[] {
  return [file, `${file}.old`];
}

/**
 * Where an unreadable server key file goes: `.old`, unless one is already there (an earlier key that may still come
 * back), then a name with the time, so no key is ever overwritten.
 *
 * @param file - The server key file.
 * @param oldExists - Whether `${file}.old` exists.
 * @param now - The time (tests).
 * @returns The new name.
 */
export function asideName(file: string, oldExists: boolean, now = Date.now()): string {
  return oldExists ? `${file}.old-${now}` : `${file}.old`;
}
