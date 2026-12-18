import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

/**
 * Devices paired for approvals (Roee 18.12: "a code only once in a while, to link the phone's approvals"). A device
 * that picked the computer's number once gets a token and approves risky asks with one tap until the pairing ends
 * (`approvalDevices.days`, 30 by default). Only a SHA-256 of the token is kept (and the config seals it on top), the
 * pairing is bound to the browser it was made on (its user agent without version numbers) and can be removed in
 * Settings › Phone. An unpaired, removed or ended device picks the number again. Research: RESEARCH_LOG "Trusted-device
 * approvals" (18.12).
 */

/** One paired device as it is saved (the token itself is never saved). */
export interface ApprovalDevice {
  id: string;
  /** A name to show ("iPhone · Safari"). */
  label: string;
  /** SHA-256 of the token, hex. */
  hash: string;
  /** SHA-256 of the user agent without numbers (the browser it was paired on), hex. */
  ua: string;
  pairedAt: number;
  expiresAt: number;
  /** The last approval it made. */
  usedAt?: number;
}

/** The header a paired device sends its token in. */
export const APPROVAL_DEVICE_HEADER = "x-kesher-approval-device";

/** The days a pairing lasts by default, and the most. */
export const DEFAULT_PAIR_DAYS = 30;
export const MAX_PAIR_DAYS = 365;
/** The most paired devices kept (the oldest goes first). */
const MAX_DEVICES = 20;
const DAY_MS = 24 * 60 * 60_000;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * The browser a pairing is bound to: the user agent with its numbers taken out, so a browser update keeps the pairing
 * and another browser or device does not get it.
 *
 * @param userAgent - The request's User-Agent.
 * @returns A hash of it.
 */
export function uaKey(userAgent: string | undefined): string {
  return sha((userAgent ?? "").replace(/[\d._]+/g, "").slice(0, 400));
}

/**
 * A short name for a device from its user agent.
 *
 * @param userAgent - The request's User-Agent.
 * @returns E.g. "Android · Chrome".
 */
export function deviceLabel(userAgent: string | undefined): string {
  const ua = userAgent ?? "";
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "Device";
  const browser = /Edg\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : /Electron/.test(ua) ? "KesherAI" : "";
  return browser ? `${os} · ${browser}` : os;
}

/**
 * The pairing length the setting asks for, kept between 1 and {@link MAX_PAIR_DAYS}.
 *
 * @param days - The setting.
 */
export function pairDays(days: number | undefined): number {
  const d = Math.round(Number(days));
  return Number.isFinite(d) && d >= 1 ? Math.min(d, MAX_PAIR_DAYS) : DEFAULT_PAIR_DAYS;
}

/**
 * Pairs a device: a new random token (given to the device once) and the record to save.
 *
 * @param list - The saved devices.
 * @param userAgent - The device's User-Agent.
 * @param days - How long the pairing lasts.
 * @param now - The time.
 * @returns The token for the device and the new list (ended pairings dropped).
 */
export function pairDevice(list: readonly ApprovalDevice[], userAgent: string | undefined, days: number | undefined, now = Date.now()): { token: string; device: ApprovalDevice; list: ApprovalDevice[] } {
  const token = randomBytes(32).toString("base64url");
  const device: ApprovalDevice = { id: randomUUID(), label: deviceLabel(userAgent), hash: sha(token), ua: uaKey(userAgent), pairedAt: now, expiresAt: now + pairDays(days) * DAY_MS };
  return { token, device, list: [...liveDevices(list, now), device].slice(-MAX_DEVICES) };
}

/**
 * The paired device a request comes from, if its token is known, not ended and sent by the same browser.
 *
 * @param list - The saved devices.
 * @param token - The token the request sent (the {@link APPROVAL_DEVICE_HEADER} header).
 * @param userAgent - The request's User-Agent.
 * @param now - The time.
 * @returns The device, or undefined (not paired, ended, removed or another browser).
 */
export function trustedDevice(list: readonly ApprovalDevice[], token: unknown, userAgent: string | undefined, now = Date.now()): ApprovalDevice | undefined {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) return undefined;
  const h = Buffer.from(sha(token), "hex");
  const ua = uaKey(userAgent);
  return list.find((d) => {
    const saved = Buffer.from(d.hash, "hex");
    return saved.length === h.length && timingSafeEqual(saved, h) && d.ua === ua && d.expiresAt > now;
  });
}

/**
 * The pairings that have not ended.
 *
 * @param list - The saved devices.
 * @param now - The time.
 */
export function liveDevices(list: readonly ApprovalDevice[], now = Date.now()): ApprovalDevice[] {
  return list.filter((d) => d.expiresAt > now);
}

/**
 * What Settings shows of a device (never its hashes).
 *
 * @param d - The device.
 * @param current - Whether it is the device asking.
 */
export function publicDevice(d: ApprovalDevice, current = false): { id: string; label: string; pairedAt: number; expiresAt: number; usedAt?: number; current: boolean } {
  return { id: d.id, label: d.label, pairedAt: d.pairedAt, expiresAt: d.expiresAt, ...(d.usedAt ? { usedAt: d.usedAt } : {}), current };
}

/**
 * Whether an ask is for an action that cannot be undone (delete, payment, sending outside): with the "code for these
 * too" setting on, a paired device still picks the number for it.
 *
 * @param name - The tool.
 * @param input - Its input.
 * @param reason - Why it asks.
 */
export function irreversibleAsk(name: string, input: unknown, reason?: string): boolean {
  let text = `${name} ${reason ?? ""}`;
  try {
    text += ` ${JSON.stringify(input ?? "").slice(0, 4000)}`;
  } catch {
    // An input that cannot be written out: the name and reason decide.
  }
  return /\b(delete|remove|rm|rmdir|del|erase|unlink|drop|truncate|wipe|format|purge|force[- ]push|push\s+(-f|--force)|reset\s+--hard)\b/i.test(text)
    || /\b(pay|payment|purchase|checkout|buy|order|transfer|charge|subscribe)\b/i.test(text)
    || /\b(send|email|mail|sms|message|post|publish|tweet|share|upload|reply)\b/i.test(text);
}
