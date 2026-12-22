/**
 * Pairing with a server from a `kesherai://connect?server=…&pk=…` link (board ServerLinkConfirm). The link carries the
 * server's Ed25519 public key (`pk`, base64url, 32 bytes). Both sides show the same short code (SAS) made from the two
 * public keys, so the person can see that the computer on the screen is the one the phone talks to. The person also
 * picks what the server may ask of this device: chat only, or full access for agents ({@link PairScope}).
 *
 * On "Connect" the peer key and scope are written at once ({@link rememberPairedServer}); requests from that server are
 * then allowed by {@link remoteAllowed}. On "Cancel" nothing is written and the caller closes the link's socket.
 * Shared by the interface (apps/web server-link-card.ts) and its tests; no crypto here (the caller hashes, so this file
 * runs in the browser and in Node alike).
 */

/** What a paired server may ask: `chat` = chat only, `agents` = full access for agents. */
export type PairScope = "chat" | "agents";

/** One paired server as kept in local storage. */
export interface PairedServer {
  /** The checked server link (from parseServerLink). */
  server: string;
  /** The server's Ed25519 public key, base64url. */
  peerKey: string;
  scope: PairScope;
  /** When the person approved, ms since 1970. */
  at: number;
}

/** The storage key of the paired servers list. */
export const PAIRED_SERVERS_KEY = "kesherai-paired-servers";

/** The part of `Storage` this file uses (localStorage, or a map in tests). */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Reads a base64url Ed25519 public key.
 *
 * @param raw - The `pk` value of the link (untrusted).
 * @returns The 32 key bytes, or null when it is not a 32-byte base64url value.
 */
export function parsePeerKey(raw: unknown): Uint8Array | null {
  if (typeof raw !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(raw)) return null;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const out = new Uint8Array(32);
  let bits = 0;
  let acc = 0;
  let n = 0;
  for (const c of raw) {
    acc = (acc << 6) | alphabet.indexOf(c);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 0xff;
    }
  }
  // 43 characters hold 258 bits: the last 2 must be zero, or the value is not a clean 32-byte key.
  return n === 32 && (acc & ((1 << bits) - 1)) === 0 ? out : null;
}

/**
 * Encodes bytes as base64url without padding.
 *
 * @param bytes - The bytes.
 */
export function toBase64Url(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = ((acc << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out += alphabet[(acc >> bits) & 63];
    }
  }
  if (bits > 0) out += alphabet[(acc << (6 - bits)) & 63];
  return out;
}

/**
 * The bytes both sides hash for the short code: a label, then the two public keys in byte order (so the phone and the
 * computer get the same code no matter who is "local").
 *
 * @param a - One Ed25519 public key (32 bytes).
 * @param b - The other.
 */
export function sasInput(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const label = new TextEncoder().encode("kesherai-pair-sas-v1");
  let first = a;
  let second = b;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      if ((a[i] ?? 0) > (b[i] ?? 0)) [first, second] = [b, a];
      break;
    }
  }
  const out = new Uint8Array(label.length + first.length + second.length);
  out.set(label, 0);
  out.set(first, label.length);
  out.set(second, label.length + first.length);
  return out;
}

/**
 * The short code shown on both screens: 6 digits from the first 4 bytes of the SHA-256 of {@link sasInput}, as "123 456".
 *
 * @param digest - The SHA-256 of {@link sasInput} (at least 4 bytes).
 */
export function sasFromDigest(digest: Uint8Array): string {
  const [b0 = 0, b1 = 0, b2 = 0, b3 = 0] = digest;
  const n = (((b0 << 24) >>> 0) + (b1 << 16) + (b2 << 8) + b3) % 1_000_000;
  const s = String(n).padStart(6, "0");
  return `${s.slice(0, 3)} ${s.slice(3)}`;
}

/** @returns The saved paired servers (bad entries dropped). */
export function pairedServers(store: KeyValueStore): PairedServer[] {
  try {
    const list: unknown = JSON.parse(store.getItem(PAIRED_SERVERS_KEY) ?? "[]");
    if (!Array.isArray(list)) return [];
    return list.filter(
      (p): p is PairedServer =>
        !!p && typeof p.server === "string" && parsePeerKey(p.peerKey) !== null && (p.scope === "chat" || p.scope === "agents") && typeof p.at === "number",
    );
  } catch {
    return [];
  }
}

/**
 * Saves an approved pairing at once (replacing an earlier one for the same server).
 *
 * @param store - localStorage, or a map in tests.
 * @param entry - The server, its key and the chosen scope.
 * @returns False when the key is not valid (nothing is written).
 */
export function rememberPairedServer(store: KeyValueStore, entry: PairedServer): boolean {
  if (parsePeerKey(entry.peerKey) === null) return false;
  const rest = pairedServers(store).filter((p) => p.server !== entry.server);
  store.setItem(PAIRED_SERVERS_KEY, JSON.stringify([...rest, { server: entry.server, peerKey: entry.peerKey, scope: entry.scope, at: entry.at }]));
  return true;
}

/**
 * Whether a request from a paired server is allowed.
 *
 * @param store - Where the pairings are kept.
 * @param server - The server link the request comes from.
 * @param kind - `chat` for chat messages, `agents` for anything that runs agents or tools.
 * @returns True only for a paired server whose scope covers the kind.
 */
export function remoteAllowed(store: KeyValueStore, server: string, kind: PairScope): boolean {
  const p = pairedServers(store).find((x) => x.server === server);
  if (!p) return false;
  return kind === "chat" || p.scope === "agents";
}

/** The words of the pairing part of the card, Hebrew and English. */
export const PAIR_TEXT = {
  sas: { he: "ודאו שאותו קוד מופיע במחשב:", en: "Check that the computer shows the same code:" },
  scope: { he: "מה מותר למחשב הזה:", en: "What this computer may do:" },
  chat: { he: "צ'אט בלבד", en: "Chat only" },
  agents: { he: "גישה מלאה לסוכנים", en: "Full access for agents" },
  sasFailed: { he: "המכשיר הזה לא יכול לחשב את קוד האימות, ולכן אי אפשר להתחבר.", en: "This device cannot make the check code, so it cannot connect." },
} as const;

/**
 * A word of the pairing part of the card.
 *
 * @param which - `sas`, `scope`, `chat`, `agents` or `sasFailed`.
 * @param he - True for Hebrew.
 */
export function pairText(which: keyof typeof PAIR_TEXT, he: boolean): string {
  return PAIR_TEXT[which][he ? "he" : "en"];
}
