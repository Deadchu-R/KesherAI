/**
 * Google sign-in for the phone's remote control of this computer (like Chrome Remote Desktop: the Google account AND
 * the PIN). The owner links their Google account once on the computer; later a phone must prove it holds that same
 * account before the PIN is even asked.
 *
 * Only the Google `sub` (the account's permanent id) and a hash of the email are kept in the config: no token, no
 * email, nothing written to a log. A phone's proof is either Google's device sign-in (the PC asks Google itself, see
 * guests.ts googleStart/googlePoll) or an ID token the phone got natively, which {@link verifyIdToken} checks against
 * Google's published keys (RS256 signature, issuer, audience, expiry, and the nonce this computer issued).
 */
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";

/** What is kept of the linked account. */
export interface LinkedGoogle {
  /** Google's permanent account id. */
  sub: string;
  /** sha256 of the lower-case email (never the email). */
  emailHash: string;
  linkedAt: string;
}

/** A Google signing key as published at Google's certs address. */
export interface Jwk {
  kid: string;
  kty: string;
  alg?: string;
  n: string;
  e: string;
}

/**
 * The kept form of an email.
 *
 * @param email - The account's email.
 */
export function emailHash(email: string): string {
  return createHash("sha256").update(`kesher-remote-google:${email.trim().toLowerCase()}`).digest("hex");
}

/** What a good ID token says about the person. */
export interface Verified {
  sub: string;
  email?: string;
  emailVerified: boolean;
}

/**
 * Checks a Google ID token: RS256 signature against one of Google's keys, issuer, audience (one of our clients), not
 * expired, and, when given, the nonce this computer issued (so a token captured earlier cannot be replayed).
 *
 * @param token - The compact JWT.
 * @param o - `clientIds`: our OAuth clients; `keys`: Google's keys; `now`: ms; `nonce`: the expected nonce.
 * @returns Who it is; throws a short reason when the token is not good.
 */
export function verifyIdToken(token: string, o: { clientIds: readonly string[]; keys: readonly Jwk[]; now: number; nonce?: string }): Verified {
  const parts = token.split(".");
  if (parts.length !== 3 || token.length > 4096) throw new Error("Not a Google token.");
  const [h, p, sig] = parts as [string, string, string];
  let head: { alg?: unknown; kid?: unknown };
  let claims: Record<string, unknown>;
  try {
    head = JSON.parse(Buffer.from(h, "base64url").toString("utf8")) as typeof head;
    claims = JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new Error("Not a Google token.");
  }
  if (head.alg !== "RS256") throw new Error("Not a Google token.");
  const key = o.keys.find((k) => k.kid === head.kid && k.kty === "RSA");
  if (!key) throw new Error("Unknown Google key.");
  const ok = verify("RSA-SHA256", Buffer.from(`${h}.${p}`), createPublicKey({ key: { kty: "RSA", n: key.n, e: key.e }, format: "jwk" }), Buffer.from(sig, "base64url"));
  if (!ok) throw new Error("The Google token's signature is wrong.");
  if (claims.iss !== "https://accounts.google.com" && claims.iss !== "accounts.google.com") throw new Error("The token is not from Google.");
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.some((a) => typeof a === "string" && o.clientIds.includes(a))) throw new Error("The token is for another app.");
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= o.now) throw new Error("The Google sign-in expired.");
  if (typeof claims.iat === "number" && claims.iat * 1000 > o.now + 5 * 60_000) throw new Error("The token is from the future.");
  if (o.nonce !== undefined && claims.nonce !== o.nonce) throw new Error("The token was not made for this sign-in.");
  if (typeof claims.sub !== "string" || !claims.sub) throw new Error("The token has no account.");
  return { sub: claims.sub, ...(typeof claims.email === "string" ? { email: claims.email } : {}), emailVerified: claims.email_verified === true };
}

/** Where Google publishes its signing keys. */
export const GOOGLE_CERTS = "https://www.googleapis.com/oauth2/v3/certs";

/** Google's signing keys, fetched when needed and kept for an hour (they rotate rarely). */
export class GoogleKeys {
  private cache: { at: number; keys: Jwk[] } | undefined;

  /**
   * @param fetcher - fetch (a fake in tests).
   * @param now - The clock (ms).
   */
  constructor(private readonly fetcher: typeof fetch = fetch, private readonly now: () => number = Date.now) {}

  /** The keys (fetched again when the cache is old or `force` is set). */
  async get(force = false): Promise<Jwk[]> {
    if (!force && this.cache && this.now() - this.cache.at < 3_600_000) return this.cache.keys;
    const res = await this.fetcher(GOOGLE_CERTS, { redirect: "error", signal: AbortSignal.timeout(15_000) });
    const j = (await res.json().catch(() => ({}))) as { keys?: unknown };
    if (!res.ok || !Array.isArray(j.keys)) throw new Error("Could not get Google's keys.");
    const keys = j.keys.filter((k): k is Jwk => !!k && typeof k === "object" && typeof (k as Jwk).kid === "string" && typeof (k as Jwk).n === "string" && typeof (k as Jwk).e === "string");
    this.cache = { at: this.now(), keys };
    return keys;
  }
}

/** How long a nonce or a sign-in ticket lives (ms). */
const TTL = 10 * 60_000;

/**
 * The computer's memory of Google sign-ins in progress: nonces it issued, and the single-use tickets a phone gets once
 * it proved the linked account (a ticket is bound to the phone that earned it and is needed, with the PIN, to start a
 * session).
 */
export class GoogleGate {
  private nonces = new Map<string, number>();
  private tickets = new Map<string, { sub: string; device: string; at: number }>();

  /** @param now - The clock (ms). */
  constructor(private readonly now: () => number = Date.now) {}

  private sweep(): void {
    const t = this.now();
    for (const [k, at] of this.nonces) if (t - at > TTL) this.nonces.delete(k);
    for (const [k, v] of this.tickets) if (t - v.at > TTL) this.tickets.delete(k);
  }

  /** A new nonce for a phone's ID-token sign-in (used once). */
  nonce(): string {
    this.sweep();
    if (this.nonces.size >= 20) this.nonces.delete(this.nonces.keys().next().value as string);
    const n = randomBytes(18).toString("base64url");
    this.nonces.set(n, this.now());
    return n;
  }

  /** Uses a nonce up: true when this computer issued it and it is still fresh. */
  takeNonce(n: string): boolean {
    this.sweep();
    return this.nonces.delete(n);
  }

  /**
   * A ticket for a phone that proved the linked account.
   *
   * @param sub - The proven account.
   * @param device - The phone's own id (hashed by the caller).
   */
  issue(sub: string, device: string): string {
    this.sweep();
    if (this.tickets.size >= 20) this.tickets.delete(this.tickets.keys().next().value as string);
    const t = randomBytes(24).toString("base64url");
    this.tickets.set(t, { sub, device, at: this.now() });
    return t;
  }

  /**
   * Whether a ticket is good for this account and phone (it stays until {@link spend}, so a wrong PIN does not make
   * the person sign in with Google again; the PIN's own lockout limits the guesses).
   */
  valid(ticket: string, sub: string, device: string): boolean {
    this.sweep();
    const v = this.tickets.get(ticket);
    return !!v && v.sub === sub && v.device === device;
  }

  /** Uses a ticket up (a session started with it). */
  spend(ticket: string): void {
    this.tickets.delete(ticket);
  }
}
