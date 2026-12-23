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
export type PhoneProvider = HubProvider & { fromPc?: true; typed?: true };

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
 * What to keep as the phone's own list after the user changed the list the chat shows. The lent entries are never
 * stored; an own entry that a lent one with the same id hides is not in that list, so it is kept (else removing or
 * adding another connection would erase the user's own key). The last entry of an id wins.
 *
 * @param own - The own list kept until now.
 * @param list - The shown list after the change (own entries, and lent ones marked `fromPc`).
 * @returns The list to store.
 */
export function ownToStore(own: readonly PhoneProvider[], list: readonly PhoneProvider[]): PhoneProvider[] {
  const kept = new Map(list.filter((p) => !p.fromPc).map((p) => [p.id, p]));
  const hidden = own.filter((o) => !kept.has(o.id) && list.some((p) => p.fromPc && p.id === o.id));
  return [...hidden, ...kept.values()];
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

/**
 * Adds the PC's providers to the phone's own list and refreshes the ones copied from it earlier: the PC holds the
 * current key, so a copy made before the key was replaced there must not stay. A key typed on the phone (`typed`) is
 * the user's choice and is kept.
 *
 * @param own - The phone's own list.
 * @param remote - What the PC answered on `GET /api/providers/sync`.
 * @returns The list to store, and how many were added and refreshed.
 */
export function adoptPcProviders(own: readonly PhoneProvider[], remote: readonly HubProvider[]): { list: PhoneProvider[]; added: number; updated: number } {
  const list = [...own];
  let added = 0;
  let updated = 0;
  for (const r of remote) {
    if (!r?.id || !r.apiKey) continue;
    const i = list.findIndex((p) => p.id === r.id);
    const old = list[i];
    if (!old) {
      list.push(r);
      added++;
    } else if (!old.typed && (old.apiKey !== r.apiKey || old.baseUrl !== r.baseUrl)) {
      list[i] = r;
      updated++;
    }
  }
  return { list, added, updated };
}

/**
 * Sends a request and follows a 307/308 itself, only while it stays with the service first asked (https, the same host
 * or a subdomain of it: ghostcli.cloud → us-server-1.ghostcli.cloud), so the key goes along and never to a stranger.
 * Android's native HTTP does not repeat a POST after a 307, and drops the key on a redirected GET.
 *
 * @param url - The connection's address.
 * @param send - Sends to one address without following redirects.
 * @returns The last answer.
 */
export async function followKeyRedirect<T extends { status: number; headers?: Record<string, string> }>(url: string, send: (url: string) => Promise<T>): Promise<T> {
  let at = url;
  for (let hop = 0; ; hop++) {
    const res = await send(at);
    const location = Object.entries(res.headers ?? {}).find(([k]) => k.toLowerCase() === "location")?.[1];
    if ((res.status !== 307 && res.status !== 308) || !location || hop >= 5) return res;
    const next = new URL(location, at).href;
    if (!sameKeyService(url, next)) return res;
    at = next;
  }
}

/** Whether the key may go to `to` when the connection's address is `from`. */
export function sameKeyService(from: string, to: string): boolean {
  const a = parseUrl(from);
  const b = parseUrl(to);
  if (!a || !b) return false;
  if (a.host === b.host) return b.https || !a.https;
  return b.https && b.host.endsWith(`.${a.host.replace(/^api\./, "")}`);
}

/**
 * Asks with the phone's key; when the service refuses it (401), asks the PC for its current key and tries once more.
 *
 * @param provider - The connection as the phone keeps it.
 * @param ask - One request; throws an error with `status` when refused.
 * @param refresh - The PC's newer copy of this connection, or undefined (unreachable, or the same key).
 * @param hebrew - The language of the error.
 */
export async function askWithCurrentKey<T>(provider: PhoneProvider, ask: (p: PhoneProvider) => Promise<T>, refresh: (p: PhoneProvider) => Promise<PhoneProvider | undefined>, hebrew: boolean): Promise<T> {
  const refused = (err: unknown): boolean => (err as { status?: unknown } | null)?.status === 401;
  try {
    return await ask(provider);
  } catch (err) {
    if (!refused(err)) throw err;
    const fresh = await refresh(provider).catch(() => undefined);
    if (fresh) {
      try {
        return await ask(fresh);
      } catch (again) {
        if (!refused(again)) throw again;
      }
    }
    throw new Error(keyRefusedText(provider, hebrew));
  }
}

/** What to tell the user when a connection's key is refused: which service, and what to do. Never holds the key. */
export function keyRefusedText(provider: Pick<PhoneProvider, "id" | "name" | "typed">, hebrew: boolean): string {
  const name = provider.name || provider.id;
  if (provider.typed) {
    return hebrew
      ? `${name} דחה את המפתח (401). הסירו את החיבור ב"מודלים דרך האינטרנט" והוסיפו אותו עם מפתח חדש.`
      : `${name} rejected the key (401). Remove the connection under the internet models and add it with a new key.`;
  }
  return hebrew
    ? `${name} דחה את המפתח (401). המפתח בטלפון ישן או בוטל. כשהמחשב דלוק וזמין לטלפון לחצו "סנכרן עם המחשב" ושלחו שוב; אם עדיין נכשל, החליפו את המפתח במחשב.`
    : `${name} rejected the key (401). The key on this phone is old or revoked. With your computer on and reachable, tap "Sync with my computer" and send again; if it still fails, replace the key on the computer.`;
}
