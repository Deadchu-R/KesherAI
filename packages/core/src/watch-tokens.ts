/**
 * Watch pairing (task r-20261209-64): a watch gets a key of its own that opens only its approvals, nothing else.
 *
 * - Pairing: on this computer the user asks for a pairing code ({@link WatchTokens.startPairing}); the PC shows it as
 *   eight digits and as a QR code. The watch (or the phone on its behalf) sends the code once to
 *   `POST /api/watch/redeem` and gets its token. A code works once, for 5 minutes, and dies after 5 wrong tries.
 * - The token (`kw_` + 32 random bytes) is shown to the watch once. This computer keeps only its SHA-256 hash, and the
 *   whole list is sealed with the system's own protection (config.ts `sealText`: Electron safeStorage, i.e. DPAPI on
 *   Windows, the Keychain on macOS, the keyring on Linux). A list sealed on another computer or account reads as empty:
 *   every watch must pair again (fails closed).
 * - Scope ({@link watchScopeAllows}): read the waiting approvals and answer Approve / Deny on a low-risk one. A
 *   high-risk approval (see {@link watchRisk}) can only be denied from a watch; every other API is refused.
 * - Revoke: one watch or all, at once (the next request with its token is refused). A token unused for
 *   {@link WATCH_IDLE_DAYS} days stops working and is dropped.
 * - Tokens are never logged; they are compared by hash in constant time.
 */
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { sealText, unsealText } from "./config.js";
import { isDangerousReason, userOnlyApproval } from "./hub-approvals.js";
import { isRecord, readJsonOr, writeJsonAtomic } from "./safe-json.js";

/** A watch token unused this many days stops working. */
export const WATCH_IDLE_DAYS = 30;
/** How long a pairing code works. */
export const PAIR_CODE_MS = 5 * 60_000;
/** Wrong codes before every open pairing code is voided. */
const MAX_WRONG = 5;
/** At most this many watches at once (oldest-used dropped first). */
const MAX_WATCHES = 10;
const DAY_MS = 86_400_000;

/** One paired watch, as kept (sealed) on disk. */
export interface WatchToken {
  id: string;
  /** What the watch called itself (cleaned, at most 40 characters). */
  name: string;
  /** SHA-256 of the token, hex. The token itself is never kept. */
  hash: string;
  createdAt: number;
  lastUsed: number;
}

/** A watch as shown in Settings (no hash). */
export type WatchView = Omit<WatchToken, "hash">;

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

/** Constant-time equality of two strings. */
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

const cleanName = (name: string) => name.replace(/[^\p{L}\p{N} ._()-]/gu, "").slice(0, 40).trim() || "Watch";

const isToken = (v: unknown): v is WatchToken => isRecord(v) && typeof v.id === "string" && typeof v.name === "string" && typeof v.hash === "string" && /^[0-9a-f]{64}$/.test(v.hash) && typeof v.createdAt === "number" && typeof v.lastUsed === "number";

/** The paired watches and the open pairing codes. */
export class WatchTokens {
  private list: WatchToken[] = [];
  private codes: Array<{ code: string; until: number }> = [];
  private wrong = 0;
  private loaded = false;
  private saving: Promise<void> = Promise.resolve();
  private lastSave = 0;

  /**
   * @param file - The sealed list (`<data>/watch-tokens.json`).
   * @param now - The clock (tests).
   */
  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** Reads the sealed list once; an unreadable or foreign-sealed list is empty (every watch pairs again). */
  async load(): Promise<void> {
    if (this.loaded) return;
    const saved = await readJsonOr<{ sealed: string } | undefined>(this.file, undefined, (v): v is { sealed: string } => isRecord(v) && typeof v.sealed === "string");
    let list: unknown = [];
    try {
      const text = saved ? unsealText(saved.sealed) : undefined;
      list = text ? JSON.parse(text) : [];
    } catch {
      list = [];
    }
    this.list = Array.isArray(list) ? list.filter(isToken) : [];
    this.loaded = true;
  }

  /** Writes the list sealed; saves run one at a time, in order. */
  private save(): Promise<void> {
    const body = { v: 1, sealed: sealText(JSON.stringify(this.list)) };
    this.saving = this.saving.then(() => writeJsonAtomic(this.file, body)).catch(() => undefined);
    return this.saving;
  }

  /** @returns A promise that settles when every save started so far has been written (tests, shutdown). */
  flushed(): Promise<void> {
    return this.saving;
  }

  /** Drops watches unused for {@link WATCH_IDLE_DAYS} days and pairing codes past their time. */
  private sweep(): boolean {
    const t = this.now();
    this.codes = this.codes.filter((c) => c.until > t);
    const before = this.list.length;
    this.list = this.list.filter((w) => t - w.lastUsed < WATCH_IDLE_DAYS * DAY_MS);
    return this.list.length !== before;
  }

  /**
   * Opens a pairing code (on this computer only; the route checks that).
   *
   * @returns The eight-digit code and when it stops working (ms).
   */
  startPairing(): { code: string; expiresAt: number } {
    this.sweep();
    const code = String(randomInt(0, 100_000_000)).padStart(8, "0");
    const expiresAt = this.now() + PAIR_CODE_MS;
    // Only the newest code works: a new one replaces any still open.
    this.codes = [{ code, until: expiresAt }];
    this.wrong = 0;
    return { code, expiresAt };
  }

  /** Voids every open pairing code (the user closed the pairing dialog). */
  cancelPairing(): void {
    this.codes = [];
  }

  /**
   * Trades a pairing code for a new watch token, once.
   *
   * @param code - The code the watch sent.
   * @param name - What the watch calls itself.
   * @returns The token (given to the watch once), or undefined for a wrong, used or expired code.
   */
  async redeem(code: string, name: string): Promise<{ id: string; token: string } | undefined> {
    await this.load();
    this.sweep();
    const given = String(code).replace(/\D/g, "");
    let hit = false;
    for (const c of this.codes) if (safeEqual(c.code, given)) hit = true;
    if (!hit) {
      // Too many wrong tries: the open code dies, so guessing cannot go on.
      if (this.codes.length && ++this.wrong >= MAX_WRONG) this.codes = [];
      return undefined;
    }
    this.codes = [];
    const token = `kw_${randomBytes(32).toString("base64url")}`;
    const t = this.now();
    const w: WatchToken = { id: randomUUID(), name: cleanName(name), hash: hashOf(token), createdAt: t, lastUsed: t };
    this.list.push(w);
    if (this.list.length > MAX_WATCHES) this.list = this.list.sort((a, b) => b.lastUsed - a.lastUsed).slice(0, MAX_WATCHES);
    await this.save();
    return { id: w.id, token };
  }

  /**
   * Finds the watch a token belongs to and notes that it was used (saved at most once a minute).
   *
   * @param token - What a request presented.
   * @returns The watch, or undefined (unknown, revoked or unused too long).
   */
  find(token: string | undefined): WatchView | undefined {
    if (!this.loaded || !token?.startsWith("kw_")) return undefined;
    if (this.sweep()) void this.save();
    const h = hashOf(token);
    let found: WatchToken | undefined;
    // Every entry is compared, so the time taken does not say which one matched.
    for (const w of this.list) if (safeEqual(w.hash, h)) found = w;
    if (!found) return undefined;
    found.lastUsed = this.now();
    if (this.now() - this.lastSave > 60_000) {
      this.lastSave = this.now();
      void this.save();
    }
    const { hash: _h, ...view } = found;
    return view;
  }

  /** @returns The paired watches for Settings (no hashes), newest first. */
  async watches(): Promise<WatchView[]> {
    await this.load();
    if (this.sweep()) await this.save();
    return this.list.map(({ hash: _h, ...w }) => w).sort((a, b) => b.createdAt - a.createdAt);
  }

  /**
   * Revokes one watch: its token stops working at once.
   *
   * @param id - The watch's id.
   * @returns Whether there was such a watch.
   */
  async revoke(id: string): Promise<boolean> {
    await this.load();
    const before = this.list.length;
    this.list = this.list.filter((w) => w.id !== id);
    if (this.list.length === before) return false;
    await this.save();
    return true;
  }

  /** Revokes every watch and voids open pairing codes. */
  async revokeAll(): Promise<void> {
    await this.load();
    this.list = [];
    this.codes = [];
    await this.save();
  }
}

/** The address a watch token may use, and nothing else. */
const WATCH_LIST = "/api/watch/approvals";
const WATCH_ANSWER = /^\/api\/watch\/approvals\/[\w-]{1,80}\/[\w-]{8,64}\/(approve|deny)$/;

/**
 * Whether a watch token may make this request: GET the waiting approvals, or POST an answer to one. Everything else
 * (settings, chats, files, the phone's own APIs, the quick-* buttons) is refused for a watch token.
 *
 * @param method - The HTTP method.
 * @param path - The decoded path, without the query.
 */
export function watchScopeAllows(method: string, path: string): boolean {
  if (method === "GET") return path === WATCH_LIST;
  if (method === "POST") return WATCH_ANSWER.test(path) && !/\/\.\.?(\/|$)/.test(path);
  return false;
}

/**
 * How risky an approval is for a watch: `high` for a browser or computer step, a command that always asks, using an
 * app on screen, or anything only the user may allow on the phone (hub-approvals.ts `userOnlyApproval`). A watch may
 * only deny a high-risk approval; its yes stays on the phone (with the number match).
 *
 * @param a - The approval's tool, reason, why-codes, and whether it is a browser/computer step.
 */
export function watchRisk(a: { tool: string; reason: string; why?: readonly string[]; control?: boolean }): "high" | "low" {
  return a.control || isDangerousReason(a.reason) || userOnlyApproval(a) ? "high" : "low";
}
