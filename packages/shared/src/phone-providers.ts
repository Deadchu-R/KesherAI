import { cleanHubProviders, type HubProvider } from "./hub-protocol.js";

/**
 * How the phone app keeps the cloud providers the PC sent it (hub message kind `providers`). Pure rules only: the
 * hub page and the app's chat page both use them; the secure storage itself (Android Keystore) is native code
 * (apps/android/plugins/notify, SecureStore.java) and the pages only pass it strings. A key is never logged here.
 *
 * Two lists are kept apart in secure storage so that a wipe cannot touch the providers the user typed in on the phone:
 * the PC's snapshot (`pc`) and the phone's own (`own`). The chat reads {@link mergeProviders} of the two.
 */

/** The PC's last snapshot as the phone keeps it. */
export interface PcSnapshot {
  items: HubProvider[];
  /** When the PC built it (ms); an older message never replaces a newer one. */
  at: number;
}

/** A provider the chat can use; `fromPc` marks the ones the PC lent (not removable on the phone). */
export type PhoneProvider = HubProvider & { fromPc?: true };

/** What the native plugin offers the hub page (KesherNotify, hub origin only). */
export interface ProvidersBridge {
  providersPcSet(o: { json: string }): Promise<unknown>;
  /** `at` (ms) keeps a tombstone next to the stored snapshot so an older message cannot come back; none: unpaired, all gone. */
  providersPcWipe(o?: { at?: number }): Promise<unknown>;
}

/**
 * Applies one `providers` message to the snapshot already kept.
 *
 * @param current - The kept snapshot, if any.
 * @param items - Untrusted list from the message.
 * @param at - When the PC sent it (ms).
 * @returns `next` is the snapshot to keep (undefined: keep nothing, i.e. wipe); `changed` is false for a stale message.
 */
export function applyPcSnapshot(current: PcSnapshot | undefined, items: unknown, at: unknown): { next: PcSnapshot | undefined; changed: boolean } {
  const when = typeof at === "number" && Number.isFinite(at) ? at : 0;
  if (current && current.at > when) return { next: current, changed: false };
  const clean = cleanHubProviders(items);
  return { next: clean.length ? { items: clean, at: when } : undefined, changed: true };
}

/**
 * Reads the phone's own list back (secure storage, or the old plaintext list). Lenient on purpose: these are the
 * user's own providers (any id or address they typed), so nothing valid is dropped; only entries without an id and a
 * key, and malformed text, read as nothing.
 *
 * @param json - The stored text.
 * @returns The providers, at most 50.
 */
export function parseStoredProviders(json: unknown): HubProvider[] {
  if (typeof json !== "string" || !json) return [];
  try {
    const list = JSON.parse(json) as unknown;
    if (!Array.isArray(list)) return [];
    const out: HubProvider[] = [];
    for (const p of list) {
      const o = p as Partial<HubProvider> | null;
      if (o && typeof o === "object" && typeof o.id === "string" && o.id && typeof o.apiKey === "string" && o.apiKey && !out.some((x) => x.id === o.id)) out.push(o as HubProvider);
      if (out.length >= 50) break;
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Reads the PC's stored snapshot back.
 *
 * @param json - The stored text.
 * @returns The snapshot, or undefined when there is none or it is malformed.
 */
export function parseStoredSnapshot(json: unknown): PcSnapshot | undefined {
  if (typeof json !== "string" || !json) return undefined;
  try {
    const o = JSON.parse(json) as { items?: unknown; at?: unknown };
    const items = cleanHubProviders(o.items);
    return items.length ? { items, at: typeof o.at === "number" ? o.at : 0 } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Hosts the PC-side provider catalog (packages/providers/src/presets.ts, cloud entries) points at. A PC snapshot whose
 * address is elsewhere is not used on the phone until the user confirms it (a forged message could carry an attacker's
 * address and receive the key). Keep in step with the presets.
 */
export const KNOWN_PROVIDER_HOSTS: readonly string[] = [
  "api.openai.com", "generativelanguage.googleapis.com", "api.mistral.ai", "api.deepseek.com", "api.x.ai", "openrouter.ai", "opencode.ai", "api.z.ai",
  "integrate.api.nvidia.com", "ghostcli.cloud", "api.cloudflare.com", "api.sambanova.ai", "api.cohere.ai", "ollama.com", "api.groq.com", "api.anthropic.com",
];

function parseUrl(url: string | undefined): { host: string; https: boolean } | undefined {
  try {
    const u = new URL(url ?? "");
    return u.host ? { host: u.host.toLowerCase(), https: u.protocol === "https:" } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The PC's lent providers that may not be used yet: an address that is neither a known provider host (over https) nor
 * one the user's own providers already use. An address that cannot be parsed (or is scheme-relative, `//host/v1`) is
 * unconfirmed too. (No address: the provider's default, fine.)
 *
 * @param own - The providers added on the phone.
 * @param pc - The PC's snapshot.
 * @returns The entries waiting for the user's confirmation.
 */
export function unconfirmedPcProviders(own: readonly HubProvider[], pc: PcSnapshot | undefined): HubProvider[] {
  const known = new Set(KNOWN_PROVIDER_HOSTS);
  const mine = new Set(own.map((o) => parseUrl(o.baseUrl)?.host).filter((h): h is string => !!h));
  return (pc?.items ?? []).filter((p) => {
    if (!p.baseUrl) return false;
    const u = parseUrl(p.baseUrl);
    if (!u) return true;
    return !((u.https && known.has(u.host)) || mine.has(u.host));
  });
}

/**
 * The list the chat uses: the phone's own providers, with the PC's lent ones over any with the same id (the PC holds
 * the current key). A lent one with an unconfirmed address ({@link unconfirmedPcProviders}) is left out.
 *
 * @param own - The providers added on the phone.
 * @param pc - The PC's snapshot.
 * @returns Own first, then the lent ones marked `fromPc`.
 */
export function mergeProviders(own: readonly HubProvider[], pc: PcSnapshot | undefined): PhoneProvider[] {
  const wait = unconfirmedPcProviders(own, pc);
  const lent = (pc?.items ?? []).filter((p) => !wait.includes(p));
  return [...own.filter((o) => !lent.some((p) => p.id === o.id)), ...lent.map((p) => ({ ...p, fromPc: true as const }))];
}

/**
 * Moves the old plaintext list into the secure one: what the secure list lacks is added.
 *
 * @param own - The providers already in secure storage.
 * @param legacy - The old localStorage text (`kesherai-phone-providers`).
 * @returns The list to store; the caller clears the plaintext once that is stored.
 */
export function migrateLegacyProviders(own: readonly HubProvider[], legacy: unknown): HubProvider[] {
  const old = parseStoredProviders(legacy);
  return [...own, ...old.filter((o) => !own.some((p) => p.id === o.id))];
}

/**
 * The hub page hands the PC's snapshot to the app: a non-empty list is stored, an empty one (the PC turned the switch
 * off) or `undefined` erases the keys. Never throws, never logs.
 *
 * @param bridge - The app's native plugin, when the page runs inside the app.
 * @param snapshot - The snapshot to hand over, or undefined to wipe.
 * @param wipeAt - With a wipe: the message time (ms) kept as the tombstone; none when the phone was unpaired.
 * @returns Whether the app took it (false: no app, or it refused).
 */
export async function handToApp(bridge: ProvidersBridge | undefined, snapshot: PcSnapshot | undefined, wipeAt?: number): Promise<boolean> {
  if (!bridge) return false;
  try {
    if (snapshot?.items.length) await bridge.providersPcSet({ json: JSON.stringify(snapshot) });
    else await (wipeAt ? bridge.providersPcWipe({ at: wipeAt }) : bridge.providersPcWipe());
    return true;
  } catch {
    return false;
  }
}
