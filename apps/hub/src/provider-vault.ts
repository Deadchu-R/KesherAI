/**
 * Provider keys at rest: AES-256-GCM with a key derived from the `HUB_KEYS_SECRET` Worker secret, which is never kept
 * in the hub's storage. The provider id is bound into each entry, so one entry cannot be read as another's.
 */
import { fromB64url, toB64url, type HubCryptoKey } from "../../../packages/shared/src/hub.js";

/** The settings part of the store, all the vault and the proxy need. */
export interface SettingsStore {
  getSetting(key: string): string | undefined;
  setSetting(key: string, value: string | undefined): void;
}

const enc = new TextEncoder();
const slot = (provider: string) => `providerKey:${provider}`;

/** Encrypted keys, one per provider. */
export class ProviderVault {
  private key?: Promise<HubCryptoKey>;

  /**
   * @param store - Where the ciphertext is kept.
   * @param secret - The Worker secret the encryption key comes from.
   */
  constructor(private readonly store: SettingsStore, private readonly secret: string) {}

  private aesKey(): Promise<HubCryptoKey> {
    return (this.key ??= (async () => {
      const base = await crypto.subtle.importKey("raw", enc.encode(this.secret), "HKDF", false, ["deriveKey"]);
      return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode("kesher-hub"), info: enc.encode("provider-keys-v1") }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    })());
  }

  /** Whether a key is saved (says nothing about it). */
  has(provider: string): boolean {
    return this.store.getSetting(slot(provider)) !== undefined;
  }

  /** Saves a key, replacing the one before. */
  async put(provider: string, apiKey: string): Promise<void> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(provider) }, await this.aesKey(), enc.encode(apiKey));
    this.store.setSetting(slot(provider), `${toB64url(iv)}.${toB64url(ct)}`);
  }

  /** The key, for the request to the provider only; undefined when none is saved or the secret changed. */
  async open(provider: string): Promise<string | undefined> {
    const [iv, ct] = (this.store.getSetting(slot(provider)) ?? "").split(".");
    if (!iv || !ct) return undefined;
    try {
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64url(iv), additionalData: enc.encode(provider) }, await this.aesKey(), fromB64url(ct));
      return new TextDecoder().decode(plain);
    } catch {
      return undefined;
    }
  }

  /** Deletes a key. */
  delete(provider: string): void {
    this.store.setSetting(slot(provider), undefined);
  }
}
