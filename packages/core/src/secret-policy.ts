/**
 * Where a secret may be stored, per OS (cross-OS secret store).
 *
 * - The OS keyring holds small secrets. Windows Credential Manager refuses blobs above 2,560 bytes, so a larger
 *   secret (an OAuth or sync JSON token) goes into a DPAPI-sealed file instead.
 * - On Linux, Electron's safeStorage may fall back to `basic_text` (a hard-coded key, i.e. plain text). That is
 *   refused: the secret is not stored, never written unencrypted.
 *
 * No Electron import here: the desktop app passes in what safeStorage reports.
 */
import type { SecretBox } from "./config.js";

/** The largest secret (in bytes) the Windows Credential Manager holds. */
export const KEYRING_MAX_BYTES = 2560;

/** Where one secret goes. */
export type SecretBackend = "keyring" | "dpapi-file";

/**
 * Chooses the store for a secret, or refuses.
 *
 * @param o.bytes - Size of the secret in UTF-8 bytes.
 * @param o.platform - `process.platform`.
 * @param o.linuxBackend - safeStorage's `getSelectedStorageBackend()` on Linux (e.g. `gnome_libsecret`, `kwallet5`, `basic_text`).
 * @returns The backend.
 * @throws When the only option on this system would be unencrypted.
 */
export function chooseSecretBackend(o: { bytes: number; platform: string; linuxBackend?: string }): SecretBackend {
  if (o.platform === "linux") {
    if (!o.linuxBackend || o.linuxBackend === "basic_text" || o.linuxBackend === "unknown") {
      throw new Error("No secure keyring on this system (basic_text): refusing to store the secret unencrypted.");
    }
    return "keyring";
  }
  if (o.platform === "win32" && o.bytes > KEYRING_MAX_BYTES) return "dpapi-file";
  return "keyring";
}

/**
 * Wraps a box so that a secret the system cannot protect is refused instead of stored as plain text.
 *
 * @param box - The system's box.
 * @param o - The platform and the Linux backend, as for {@link chooseSecretBackend}.
 * @returns A box whose `seal` throws on an unencrypted Linux backend (callers of sealText then keep the secret out of files only if they check; see watch-tokens).
 */
export function guardSecretBox(box: SecretBox, o: { platform: string; linuxBackend?: string }): SecretBox {
  return {
    seal: (text) => {
      chooseSecretBackend({ bytes: Buffer.byteLength(text, "utf8"), platform: o.platform, linuxBackend: o.linuxBackend });
      return box.seal(text);
    },
    unseal: (text) => box.unseal(text),
  };
}
