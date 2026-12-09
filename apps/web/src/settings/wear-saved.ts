/**
 * Settings → Watch: the watches this phone has already installed on, and how to reach one again without typing
 * its address. Pure logic (storage + address fallback) so it is tested without a phone; the screen is
 * SavedWatches.tsx.
 *
 * Privacy: only what the user sees (the watch's name) and its private Wi-Fi address are kept, in the phone app's own
 * storage (the WebView's localStorage inside the app: not shared, not synced, never in git or sent anywhere). The
 * adb key that makes the watch trust the phone stays where it already was (WearAdbKey, app-private files).
 */
import { isLocalAddress, cleanAddress, type Words, type WearProblem } from "./wear-install";

/** One watch the phone installed on successfully. */
export interface SavedWatch {
  id: string;
  /** The name the phone's Wear OS app gave the watch. */
  name: string;
  /** Last known "ip:port" of its wireless debugging (private address). */
  address: string;
  /** Milliseconds since 1970 of the last successful connect. */
  lastSeen: number;
}

/** The part of localStorage this file uses (a fake in tests). */
export interface KeyValue {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const SAVED_KEY = "kesher.wear.watches.v1";
/** More watches than this is not a real use; the oldest is dropped. */
export const MAX_WATCHES = 5;
const MAX_NAME = 60;

/** Reads the list, dropping anything malformed (a hand-edited or older value must never break the screen). */
export function loadWatches(store: KeyValue): SavedWatch[] {
  let raw: unknown;
  try {
    raw = JSON.parse(store.getItem(SAVED_KEY) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SavedWatch[] = [];
  for (const r of raw as Array<Partial<SavedWatch> | null>) {
    if (!r || typeof r.id !== "string" || typeof r.name !== "string" || typeof r.address !== "string") continue;
    if (!r.id || seen.has(r.id) || !isLocalAddress(r.address)) continue;
    const lastSeen = typeof r.lastSeen === "number" && Number.isFinite(r.lastSeen) ? r.lastSeen : 0;
    seen.add(r.id);
    out.push({ id: r.id, name: r.name.slice(0, MAX_NAME), address: cleanAddress(r.address), lastSeen });
  }
  return out.slice(0, MAX_WATCHES);
}

function save(store: KeyValue, list: SavedWatch[]): SavedWatch[] {
  const kept = [...list].sort((a, b) => b.lastSeen - a.lastSeen).slice(0, MAX_WATCHES);
  try {
    store.setItem(SAVED_KEY, JSON.stringify(kept));
  } catch {
    // Storage full or blocked: the watch simply is not remembered; nothing else depends on it.
  }
  return kept;
}

/**
 * Remembers a watch after a successful install. The same watch is found by its address first (a rename on the
 * watch keeps one entry), then by its name (its address changed); otherwise it is a new one. A bad address is
 * ignored.
 */
export function rememberWatch(store: KeyValue, w: { name?: string; address: string; now: number }): SavedWatch[] {
  const list = loadWatches(store);
  if (!isLocalAddress(w.address)) return list;
  const address = cleanAddress(w.address);
  const name = (w.name ?? "").trim().slice(0, MAX_NAME);
  const same = list.find((x) => x.address === address) ?? (name ? list.find((x) => x.name === name) : undefined);
  if (same) {
    same.address = address;
    same.lastSeen = w.now;
    if (name) same.name = name;
    return save(store, list);
  }
  let n = list.length + 1;
  while (list.some((x) => x.id === `w${n}`)) n++;
  list.push({ id: `w${n}`, name: name || "Watch", address, lastSeen: w.now });
  return save(store, list);
}

/** Removes one watch from the phone's memory (the watch itself is untouched). */
export function forgetWatch(store: KeyValue, id: string): SavedWatch[] {
  return save(store, loadWatches(store).filter((x) => x.id !== id));
}

/** What one try at an address came to (read from the plugin's state when the install ends). */
export type AttemptResult = { ok: true } | { ok: false; problem: WearProblem };

/** What the screen should do after trying the saved address, and the rediscovered one when needed. */
export type ConnectOutcome =
  | { kind: "ok"; address: string; changed: boolean }
  /** The watch no longer trusts this phone ("unauthorized"): only then the pairing code is asked again. */
  | { kind: "repair" }
  /** Neither the saved nor a found address answered: ask for the address by hand, calmly. */
  | { kind: "manual" }
  /** Something else went wrong (no space, other signing key…): show it as the guide does. */
  | { kind: "failed"; problem: WearProblem };

export interface ConnectDeps {
  /** Connects to "ip:port" and installs / updates; the plugin's own problem code when it fails. */
  attempt(address: string): Promise<AttemptResult>;
  /** Looks for the watch on the Wi-Fi (mDNS); an address that is not one of `tried`, or undefined. */
  rediscover(tried: readonly string[]): Promise<string | undefined>;
}

/** Problems that only mean "not at this address (any more)". */
const MOVED: ReadonlySet<WearProblem> = new Set<WearProblem>(["UNREACHABLE", "DROPPED"]);

/**
 * The address fallback: saved address first; if the watch is not there (new Wi-Fi / DHCP address) look for it on the
 * Wi-Fi and try what is found; only then ask the user. No pairing code unless the watch says it does not know the
 * phone (NOT_PAIRED).
 */
export async function connectSaved(saved: string, deps: ConnectDeps): Promise<ConnectOutcome> {
  const first = await deps.attempt(saved);
  if (first.ok) return { kind: "ok", address: saved, changed: false };
  if (first.problem === "NOT_PAIRED") return { kind: "repair" };
  if (!MOVED.has(first.problem)) return { kind: "failed", problem: first.problem };

  const found = await deps.rediscover([saved]);
  if (!found || found === saved || !isLocalAddress(found)) return { kind: "manual" };
  const again = await deps.attempt(found);
  if (again.ok) return { kind: "ok", address: found, changed: true };
  if (again.problem === "NOT_PAIRED") return { kind: "repair" };
  return MOVED.has(again.problem) ? { kind: "manual" } : { kind: "failed", problem: again.problem };
}

/** "Last seen" in words: today, yesterday, or N days ago (days by the clock difference, not the calendar). */
export function seenText(lastSeen: number, now: number, he: boolean): string {
  if (!lastSeen) return he ? "עוד לא נראה" : "Not seen yet";
  const days = Math.max(0, Math.floor((now - lastSeen) / 86_400_000));
  if (days === 0) return he ? "נראה היום" : "Seen today";
  if (days === 1) return he ? "נראה אתמול" : "Seen yesterday";
  return he ? `נראה לפני ${days} ימים` : `Seen ${days} days ago`;
}

/** The words of the saved-watch card (Hebrew, English). */
export const SAVED_COPY = {
  title: ["השעון שלך", "Your watch"],
  titleMany: ["השעונים שלך", "Your watches"],
  connect: ["התחברות ועדכון", "Connect and update"],
  forget: ["לשכוח", "Forget"],
  another: ["להתקין בשעון אחר", "Install on another watch"],
  trying: ["מתחבר לשעון…", "Connecting to the watch…"],
  searching: ["הכתובת השתנתה. מחפש את השעון ברשת…", "The address changed. Looking for the watch on the Wi-Fi…"],
  done: ["מחובר, והשעון מעודכן.", "Connected, and the watch is up to date."],
  doneMoved: ["מצאתי את השעון בכתובת חדשה ושמרתי אותה.", "Found the watch at a new address and saved it."],
  manual: [
    "לא מצאתי את השעון ברשת. זה קורה כשהשעון נרדם או עבר רשת. להעיר אותו, לוודא ש-Wireless debugging דלוק ולהקליד את הכתובת שמופיעה בו.",
    "Could not find the watch on the Wi-Fi. This happens when it fell asleep or joined another network. Wake it, check Wireless debugging is on, and type the address it shows.",
  ],
  repair: [
    "השעון כבר לא מכיר את הטלפון הזה, אז צריך צימוד חדש עם קוד. הדרך שלמטה מובילה בו.",
    "The watch no longer trusts this phone, so it needs a new pairing code. The steps below lead you through it.",
  ],
  tryAddress: ["לנסות בכתובת הזאת", "Try this address"],
  addressLabel: ["כתובת השעון (IP:פורט)", "Watch address (IP:port)"],
  forgetAsk: ["לשכוח את השעון הזה בטלפון? השעון עצמו לא ישתנה.", "Forget this watch on the phone? The watch itself stays as it is."],
  forgetYes: ["כן, לשכוח", "Yes, forget"],
  cancel: ["ביטול", "Cancel"],
} as const satisfies Record<string, Words>;
