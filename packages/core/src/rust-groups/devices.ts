import { timingSafeEqual } from "node:crypto";
import type { RustGroupSlot } from "./slot.js";

/**
 * Not ready: nothing in kesherd serves these yet, and decisions 3 and 4 (docs/RUST_DECISIONS.md) stay off until every
 * gate holds and is reviewed (docs/security/RUST_FRONT_REVIEW.md; RUST_SPLIT.md "FG", "HL" and DH7.1).
 */
export const devices: RustGroupSlot = { id: "devices", he: "מכשירים, גישה והתראות", en: "Devices, access and notifications", ready: false, dependsOn: ["turns"] };

/** The mark kesherd's front puts on a request it passes on (appauth/forward.rs). */
export const FRONT_MARK = "x-kesher-front";
/** The caller's socket address, as the front saw it. */
export const FRONT_PEER = "x-kesher-front-peer";

/** A request's headers, as Node gives them. */
export type FrontHeaders = Readonly<Record<string, string | string[] | undefined>>;

const loopback = (ip: string): boolean => /^(::1|(::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.test(ip);

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Where a request came from, when kesherd may have passed it on (decision 3, gate 4). Nothing calls this yet.
 *
 * A request without a mark came to the app directly: its socket address stands, as today. A marked one is taken only
 * from this computer with the right mark, and is then judged by the caller's address, never by kesherd's.
 *
 * @param mark - The mark of the kesherd this app started, or undefined when the app is the owner.
 * @param socketIp - The address of the socket the request came on.
 * @param headers - The request's headers.
 * @returns The caller's address, or undefined when the request must be refused.
 */
export function frontedCaller(mark: string | undefined, socketIp: string, headers: FrontHeaders): string | undefined {
  const given = headers[FRONT_MARK];
  const peer = headers[FRONT_PEER];
  if (given === undefined && peer === undefined) return socketIp;
  if (!mark || !loopback(socketIp) || typeof given !== "string" || typeof peer !== "string" || !peer) return undefined;
  return same(given, mark) ? peer : undefined;
}
