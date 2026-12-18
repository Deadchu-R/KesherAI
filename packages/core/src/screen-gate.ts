/**
 * The screen gate for the screen-aware co-pilot (research gemini-2026-12-15-screen-aware-co-pilot-that-bot): what the
 * co-pilot sees on screen passes here before it may leave the computer, and every action it wants to take on the
 * screen passes here before it runs.
 *
 * - Egress: text read from the screen is redacted with the leak guard (keys, passwords, cards, ID numbers, ...), and
 *   the screenshot's pixels under those words are pixelated, so secrets and cards never reach a cloud model.
 * - Per-app Restricted mode: each app is `granted` (seen and acted on), `restricted` (seen by the local model only:
 *   no cloud egress, no actions) or not listed (blocked: nothing is captured or done).
 * - Digest-bound approvals: an approval covers one exact action on one exact frame (a SHA-256 digest of the app, the
 *   action and the frame), lives a short time and is used once. A missing, changed, expired or reused approval is
 *   refused.
 *
 * Pure apart from hashing; the clock is passed in, so the tests need no timers.
 */
import { createHash } from "node:crypto";
import { findLeaks, redactLeaks, type LeakContext, type LeakHit, type LeakKind } from "@kesher/shared";

/** How much the co-pilot may do in one app. */
export type AppAccess = "granted" | "restricted" | "blocked";

/** The user's per-app grants (key: the app's process or bundle name, case-insensitive). Unlisted apps are blocked. */
export type AppGrants = Readonly<Record<string, "granted" | "restricted">>;

/** What the gate allows for one app. */
export interface AppVerdict {
  access: AppAccess;
  /** The screen may be captured at all (granted or restricted). */
  capture: boolean;
  /** Captured content may go to a cloud model (granted only). */
  cloud: boolean;
  /** Actions (clicks, typing) may run (granted only, and only with an approval). */
  act: boolean;
}

/**
 * Looks up what the co-pilot may do in an app. Apps the user has not granted are blocked.
 * @param app The app's process or bundle name (e.g. `chrome.exe`).
 * @param grants The user's per-app grants.
 */
export function appAccess(app: string, grants: AppGrants): AppVerdict {
  const key = app.trim().toLowerCase();
  let access: AppAccess = "blocked";
  if (key) for (const [name, v] of Object.entries(grants)) if (name.trim().toLowerCase() === key && (v === "granted" || v === "restricted")) access = v;
  return { access, capture: access !== "blocked", cloud: access === "granted", act: access === "granted" };
}

/** One word read from the screen (OCR or the accessibility tree), with its box in frame pixels. */
export interface ScreenWord {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A rectangle in frame pixels. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** An RGBA frame (4 bytes a pixel, row by row). */
export interface Frame {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

/** Kinds that are always blurred on screenshots (the screen shows many harmless emails and paths; these never are). */
export const SCREEN_BLUR_KINDS: readonly LeakKind[] = ["private-key", "key", "password", "card", "id-number", "never-send"];

/**
 * Finds the word boxes that hold a secret, card or ID. The words are joined with single spaces (so a card number split
 * into four groups still matches), and every word that overlaps a hit is returned, padded by a few pixels.
 * @param words The words on screen, in reading order.
 * @param ctx The leak guard's context (the user's "never send" list and so on).
 * @param kinds Which leak kinds to blur (default {@link SCREEN_BLUR_KINDS}).
 */
export function sensitiveRects(words: readonly ScreenWord[], ctx: LeakContext = {}, kinds: readonly LeakKind[] = SCREEN_BLUR_KINDS): Rect[] {
  const spans: Array<{ start: number; end: number }> = [];
  let text = "";
  for (const w of words) {
    if (text) text += " ";
    spans.push({ start: text.length, end: text.length + w.text.length });
    text += w.text;
  }
  const hits = findLeaks(text, ctx).filter((h: LeakHit) => kinds.includes(h.kind));
  const pad = 2;
  const out: Rect[] = [];
  words.forEach((w, i) => {
    const s = spans[i];
    if (!s || !hits.some((h) => h.start < s.end && h.end > s.start)) return;
    out.push({ x: Math.max(0, Math.floor(w.x) - pad), y: Math.max(0, Math.floor(w.y) - pad), w: Math.ceil(w.w) + pad * 2, h: Math.ceil(w.h) + pad * 2 });
  });
  return out;
}

/**
 * Pixelates rectangles of an RGBA frame in place: each block becomes its average colour, so the text cannot be read
 * back (a blur can be partly undone; coarse blocks cannot).
 * @param frame The frame (changed in place).
 * @param rects The rectangles to hide (clipped to the frame).
 * @param block The block size in pixels (default 12).
 */
export function pixelate(frame: Frame, rects: readonly Rect[], block = 12): void {
  const { width, height, data } = frame;
  for (const r of rects) {
    const x0 = Math.max(0, Math.floor(r.x)), y0 = Math.max(0, Math.floor(r.y));
    const x1 = Math.min(width, Math.ceil(r.x + r.w)), y1 = Math.min(height, Math.ceil(r.y + r.h));
    for (let by = y0; by < y1; by += block) {
      for (let bx = x0; bx < x1; bx += block) {
        const ex = Math.min(x1, bx + block), ey = Math.min(y1, by + block);
        let r0 = 0, g0 = 0, b0 = 0, a0 = 0, n = 0;
        for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) {
          const p = (y * width + x) * 4;
          r0 += data[p] ?? 0;
          g0 += data[p + 1] ?? 0;
          b0 += data[p + 2] ?? 0;
          a0 += data[p + 3] ?? 0;
          n++;
        }
        if (!n) continue;
        const avg = [r0, g0, b0, a0].map((v) => Math.round(v / n));
        for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) {
          const p = (y * width + x) * 4;
          for (let c = 0; c < 4; c++) data[p + c] = avg[c] ?? 0;
        }
      }
    }
  }
}

/** What may leave the computer for one captured frame. */
export type EgressResult =
  | { ok: true; text: string; frame: Frame; blurred: number; hidden: number }
  | { ok: false; reason: "blocked-app" | "restricted-app" };

/**
 * Prepares a captured frame and its screen text for a cloud model: blocked and restricted apps are refused, the text
 * is redacted with the leak guard and the boxes of secrets and cards are pixelated (on a copy of the frame).
 * @param input The app, its frame, the words on it and the user's grants.
 * @param ctx The leak guard's context.
 */
export function prepareCloudEgress(input: { app: string; frame: Frame; words: readonly ScreenWord[]; grants: AppGrants }, ctx: LeakContext = {}): EgressResult {
  const v = appAccess(input.app, input.grants);
  if (!v.capture) return { ok: false, reason: "blocked-app" };
  if (!v.cloud) return { ok: false, reason: "restricted-app" };
  const rects = sensitiveRects(input.words, ctx);
  const frame: Frame = { width: input.frame.width, height: input.frame.height, data: new Uint8ClampedArray(input.frame.data) };
  pixelate(frame, rects);
  const red = redactLeaks(input.words.map((w) => w.text).join(" "), ctx);
  return { ok: true, text: red.text, frame, blurred: rects.length, hidden: red.hits.length };
}

/** One action the co-pilot wants to take (a click, typing, a key). */
export interface ScreenAction {
  kind: string;
  /** Everything that decides what the action does (target, text, keys). Key order does not matter. */
  args: Readonly<Record<string, unknown>>;
}

/** JSON with sorted object keys, so equal actions hash equally. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

/**
 * Hashes a frame's pixels (SHA-256, hex), so an approval is bound to what the user saw.
 * @param frame The frame.
 */
export function frameHash(frame: Frame): string {
  return createHash("sha256").update(`${frame.width}x${frame.height}:`).update(frame.data).digest("hex");
}

/**
 * The digest an approval is bound to: the app, the action and the frame the user approved it on.
 * @param app The app's name.
 * @param action The action.
 * @param frameDigest {@link frameHash} of the frame shown when asking.
 */
export function actionDigest(app: string, action: ScreenAction, frameDigest: string): string {
  return createHash("sha256").update(canonical({ app: app.trim().toLowerCase(), kind: action.kind, args: action.args, frame: frameDigest })).digest("hex");
}

/** Why an action was refused. */
export type ActionRefusal = "blocked-app" | "restricted-app" | "missing-digest" | "unknown-digest" | "digest-mismatch" | "expired" | "used";

/** How long an approval lives by default (ms). */
export const APPROVAL_TTL_MS = 60_000;

/** Approvals of screen actions: issued when the user says yes, checked (and used up) right before the action runs. */
export class ScreenApprovals {
  private readonly items = new Map<string, { expiresAt: number; used: boolean }>();

  /**
   * @param now The clock (ms).
   * @param ttlMs How long an approval lives.
   */
  constructor(private readonly now: () => number = Date.now, private readonly ttlMs = APPROVAL_TTL_MS) {}

  /**
   * Records the user's approval of one action on one frame and returns its digest.
   * @param app The app's name.
   * @param action The approved action.
   * @param frameDigest {@link frameHash} of the frame the user saw.
   */
  approve(app: string, action: ScreenAction, frameDigest: string): { digest: string; expiresAt: number } {
    this.prune();
    const digest = actionDigest(app, action, frameDigest);
    const expiresAt = this.now() + this.ttlMs;
    this.items.set(digest, { expiresAt, used: false });
    return { digest, expiresAt };
  }

  /**
   * Checks an action right before it runs: the app must be granted and the digest must exist, match this exact action
   * and frame, be unexpired and unused. A passing check uses the approval up.
   * @param input The app, the action, the current frame's hash, the digest the caller holds and the user's grants.
   */
  authorize(input: { app: string; action: ScreenAction; frameDigest: string; digest?: string; grants: AppGrants }): { ok: true } | { ok: false; reason: ActionRefusal } {
    const v = appAccess(input.app, input.grants);
    if (!v.capture) return { ok: false, reason: "blocked-app" };
    if (!v.act) return { ok: false, reason: "restricted-app" };
    if (!input.digest) return { ok: false, reason: "missing-digest" };
    const item = this.items.get(input.digest);
    if (!item) return { ok: false, reason: "unknown-digest" };
    if (actionDigest(input.app, input.action, input.frameDigest) !== input.digest) return { ok: false, reason: "digest-mismatch" };
    if (item.used) return { ok: false, reason: "used" };
    if (this.now() >= item.expiresAt) {
      this.items.delete(input.digest);
      return { ok: false, reason: "expired" };
    }
    item.used = true;
    return { ok: true };
  }

  /** Drops expired approvals. */
  private prune(): void {
    const t = this.now();
    for (const [k, v] of this.items) if (t >= v.expiresAt) this.items.delete(k);
  }
}
