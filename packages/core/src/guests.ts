import { createHash, randomBytes, randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { OwnedCommands } from "./owned-commands.js";
import { cleanForShare } from "./shares.js";
import { writeDurable } from "./store-lock.js";

/**
 * Working together on one project (docs/COLLABORATION.md, approved by Roee 2026-11-18), stage 1: a one-time invite
 * link for one project, read or edit, that ends after 1 hour to 7 days. The first person to open it writes their name
 * and gets a device key whose scope is that project only (`project:<id>:read|edit`); the auth hook lets such a key
 * reach `/api/guest/*` and nothing else. Only a hash of each invite token is kept here.
 */

/** What a guest may do in the project. */
export type GuestRole = "read" | "edit";

/** One invite, as kept in guest-invites.json. */
export interface GuestInvite {
  id: string;
  /** SHA-256 of the token (the token itself is shown once, in the link). */
  hash: string;
  projectId: string;
  role: GuestRole;
  createdAt: string;
  expiresAt: string;
  /** An email invite: only this Google account (verified) may accept it. */
  email?: string;
  /** When it was used, and the name the guest gave. */
  usedAt?: string;
  usedBy?: string;
}

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
const TOKEN = /^[A-Za-z0-9_-]{32,64}$/;
const SCOPE = /^project:([\w-]{1,80}):(read|edit)$/;

/**
 * The project and role of a guest key's scope.
 *
 * @param scope - A device key's scope.
 * @returns The project and role, or undefined for any other scope.
 */
export function guestOf(scope: string | undefined): { projectId: string; role: GuestRole } | undefined {
  const m = scope ? SCOPE.exec(scope) : null;
  return m ? { projectId: m[1]!, role: m[2] as GuestRole } : undefined;
}

/**
 * A guest key's scope.
 *
 * @param projectId - The project.
 * @param role - Read or edit.
 * @returns `project:<id>:<role>`.
 */
export const guestScope = (projectId: string, role: GuestRole): `project:${string}:${GuestRole}` => `project:${projectId}:${role}`;

/** A guest's name: letters, digits, spaces and a few marks, at most 40. */
export const guestName = (name: string): string => name.replace(/[^\p{L}\p{N} ._'-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 40);

/**
 * Whether a guest's name would read as someone else on a shared chat's page, where each message shows who wrote it
 * ("Owner", "KesherAI", "You", in English and Hebrew).
 *
 * @param name - A name already cleaned by {@link guestName}.
 */
export const reservedGuestName = (name: string): boolean => /^(the )?(owner|kesher ?ai|kesher|ai|you|me|admin|system)$|^(ה?בעלים|אתה|את|קשר|קשר ?AI)$/iu.test(name.trim());

/** The invites, in one JSON file. Changes are made under its lock, by kesherd when it is on (port/invite_writes.rs). */
export class GuestInvites {
  private readonly owned: OwnedCommands;

  /**
   * @param file - guest-invites.json in KesherAI's data folder.
   * @param kesherd - Whether and where kesherd runs.
   */
  constructor(file: string, kesherd?: () => KesherdPortOptions | undefined) {
    this.owned = new OwnedCommands(file, "/store/invites", kesherd);
  }

  private async read(): Promise<GuestInvite[]> {
    const text = await this.owned.text();
    try {
      const v = JSON.parse(text ?? "[]") as unknown;
      return Array.isArray(v) ? (v as GuestInvite[]) : [];
    } catch {
      return [];
    }
  }

  private async write(list: GuestInvite[]): Promise<void> {
    // Invites that ended over a week ago are dropped.
    const keep = list.filter((i) => Date.parse(i.expiresAt) > Date.now() - 7 * 86_400_000 || i.usedAt);
    await writeDurable(this.owned.file, JSON.stringify(keep, null, 1), 0o600);
  }

  /**
   * Makes an invite.
   *
   * @param projectId - The project shared.
   * @param role - Read or edit.
   * @param hours - How long the link works: 1 to 168 (an email invite: to 8760).
   * @param email - For an email invite: only this Google account may accept it.
   * @returns The token (for the link; only its hash is kept) and the invite.
   */
  async create(projectId: string, role: GuestRole, hours: number, email?: string): Promise<{ token: string; invite: GuestInvite }> {
    if (!/^[\w-]{1,80}$/.test(projectId)) throw new Error("No such project.");
    if (role !== "read" && role !== "edit") throw new Error("Role: read or edit.");
    const mail = email?.trim().toLowerCase();
    if (mail !== undefined && !/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(mail)) throw new Error("That is not an email address.");
    const h = Math.round(hours);
    // A link works up to 7 days; an email invite (only that Google account can use it) up to a year.
    if (!(h >= 1 && h <= (mail ? 8760 : 168))) throw new Error(mail ? "An email invite can work 1 hour to a year." : "The link can work 1 hour to 7 days.");
    const token = randomBytes(32).toString("base64url");
    const invite: GuestInvite = { id: randomUUID(), hash: hashOf(token), projectId, role, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + h * 3_600_000).toISOString(), ...(mail ? { email: mail } : {}) };
    await this.owned.one(async () => {
      if (await this.owned.send({ op: "add", invite })) return;
      await this.owned.locked(async () => this.write([...(await this.read()), invite]));
    });
    return { token, invite };
  }

  /**
   * An invite that can still be used.
   *
   * @param token - From the link.
   * @returns The invite, or undefined when it is unknown, used or ended.
   */
  async open(token: string): Promise<GuestInvite | undefined> {
    if (!TOKEN.test(token)) return undefined;
    const h = hashOf(token);
    const i = (await this.read()).find((x) => x.hash === h);
    return i && !i.usedAt && Date.parse(i.expiresAt) > Date.now() ? i : undefined;
  }

  /**
   * Uses an invite (once): it stops working.
   *
   * @param token - From the link.
   * @param name - The guest's name.
   * @returns The invite, or undefined when it cannot be used.
   */
  async use(token: string, name: string): Promise<GuestInvite | undefined> {
    if (!TOKEN.test(token)) return undefined;
    const h = hashOf(token);
    const by = guestName(name) || "Guest";
    return this.owned.one(async () => {
      const theirs = await this.owned.send({ op: "use", hash: h, name: by });
      if (theirs) return (theirs.invite as GuestInvite | null) ?? undefined;
      return this.owned.locked(async () => {
        const list = await this.read();
        const i = list.find((x) => x.hash === h);
        if (!i || i.usedAt || Date.parse(i.expiresAt) <= Date.now()) return undefined;
        i.usedAt = new Date().toISOString();
        i.usedBy = by;
        await this.write(list);
        return i;
      });
    });
  }

  /**
   * The project's invites, newest first (no hashes).
   *
   * @param projectId - The project.
   */
  async list(projectId: string): Promise<Array<Omit<GuestInvite, "hash">>> {
    return (await this.read())
      .filter((i) => i.projectId === projectId)
      .map(({ hash: _h, ...i }) => i)
      .reverse();
  }

  /**
   * Cancels an unused invite.
   *
   * @param id - The invite.
   * @returns Whether one was cancelled.
   */
  async cancel(id: string): Promise<boolean> {
    return this.owned.one(async () => {
      const theirs = await this.owned.send({ op: "cancel", id });
      if (theirs) return theirs.cancelled === true;
      return this.owned.locked(async () => {
        const list = await this.read();
        const left = list.filter((i) => i.id !== id || i.usedAt);
        if (left.length === list.length) return false;
        await this.write(left);
        return true;
      });
    });
  }
}

/** Counts each guest's answers per day (the owner's computer answers them), kept in memory. */
export class GuestQuota {
  private used = new Map<string, { day: string; n: number }>();

  /**
   * Takes one answer from a guest's daily allowance.
   *
   * @param id - The guest's device id.
   * @param limit - Answers a day.
   * @returns What is left after this one, or -1 when none was left.
   */
  take(id: string, limit: number): number {
    const day = new Date().toISOString().slice(0, 10);
    const u = this.used.get(id);
    const n = u && u.day === day ? u.n : 0;
    if (n >= limit) return -1;
    this.used.set(id, { day, n: n + 1 });
    return limit - n - 1;
  }

  /**
   * What is left today.
   *
   * @param id - The guest's device id.
   * @param limit - Answers a day.
   */
  left(id: string, limit: number): number {
    const u = this.used.get(id);
    return Math.max(0, limit - (u && u.day === new Date().toISOString().slice(0, 10) ? u.n : 0));
  }
}

/** At most `max` actions in any `ms` for each guest, kept in memory. */
export class GuestRate {
  private readonly times = new Map<string, number[]>();

  /**
   * @param max - Actions allowed in the window.
   * @param ms - The window.
   */
  constructor(private readonly max: number, private readonly ms: number) {}

  /**
   * Counts one action.
   *
   * @param id - The guest's device id.
   * @param now - The time (for tests).
   * @returns False when the window is full.
   */
  allow(id: string, now = Date.now()): boolean {
    const times = (this.times.get(id) ?? []).filter((t) => now - t < this.ms);
    this.times.set(id, times);
    if (times.length >= this.max) return false;
    times.push(now);
    return true;
  }
}

/**
 * A queue for each key: a task starts after the earlier ones of its key ended, so a cap that is checked and then used
 * holds for requests that arrive together.
 */
export function oneAtATime(): <T>(key: string, task: () => Promise<T>) => Promise<T> {
  const tails = new Map<string, Promise<unknown>>();
  return <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const run = (tails.get(key) ?? Promise.resolve()).then(task);
    const tail: Promise<unknown> = run.catch(() => undefined).then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    tails.set(key, tail);
    return run;
  };
}

/** What the owner is told about a guest (stage 2 of docs/COLLABORATION.md). */
export type GuestAlert = "outside" | "new-address" | "busy" | "night";

/**
 * Watches guests' requests for what the owner should hear about: a try to reach outside the shared project, a new
 * network address, or very many requests in a minute. Each kind is said at most once in 10 minutes per guest; the
 * first address a guest comes from is learnt quietly.
 */
export class GuestWatch {
  private addresses = new Map<string, Set<string>>();
  private recent = new Map<string, number[]>();
  private said = new Map<string, number>();

  /**
   * One request by a guest.
   *
   * @param guest - The guest's device id.
   * @param address - Where it came from.
   * @param status - The answer's status (403: outside the project).
   * @param now - The time (for tests).
   * @param night - Whether to say so when it is 23:00–07:00 here (the owner's "quiet hours" switch).
   * @param counted - False for a scene's beats and models (rate-limited on their own), so they never make "busy".
   * @returns What to tell the owner, if anything.
   */
  see(guest: string, address: string, status: number, now = Date.now(), night = false, counted = true): GuestAlert[] {
    const out: GuestAlert[] = [];
    const once = (kind: GuestAlert) => {
      const key = `${guest}|${kind}`;
      if (now - (this.said.get(key) ?? -Infinity) < 600_000) return;
      this.said.set(key, now);
      out.push(kind);
    };
    if (status === 403) once("outside");
    const known = this.addresses.get(guest);
    if (!known) this.addresses.set(guest, new Set([address]));
    else if (!known.has(address)) {
      if (known.size < 20) known.add(address);
      once("new-address");
    }
    const times = (this.recent.get(guest) ?? []).filter((t) => now - t < 60_000);
    if (counted) times.push(now);
    this.recent.set(guest, times);
    if (times.length > 120) once("busy");
    const hour = new Date(now).getHours();
    if (night && (hour >= 23 || hour < 7)) once("night");
    return out;
  }
}

/**
 * Files a guest never sees in a shared project's folder: environment files, keys and certificates, credentials,
 * sign-ins and browser profile files, and anything under .git, .ssh and the other key folders (the names of
 * kesherd's guard.rs).
 */
export const GUEST_SECRET = /(^|[\\/])(\.env(\.[\w.-]*)?|[^\\/]*\.(pem|key|p12|pfx|ppk|keystore|jks|kdbx|env)|id_(rsa|ed25519|ecdsa|dsa)(\.pub)?|\.npmrc|\.pypirc|[._]netrc|\.git-credentials|\.dockercfg|\.?credentials(\.json)?|(\.claude|\.?mcp|mcp-auth|google-client|watch-tokens|free-cloud)\.json|hub-secret\.txt|server-key\.sealed(\.old)?|secrets?(\.[\w-]+)?\.(json|ya?ml|toml|env)|login data|cookies(\.sqlite|\.txt)?|logins\.json|key4\.db|local state|web data|\.config[\\/]gh([\\/].*)?|\.(git|ssh|gnupg|aws|azure|kube|docker|password-store|mozilla|thunderbird)([\\/].*)?)$/i;

/** A name as the file system opens it: Windows drops trailing dots and spaces, and ":…" names a stream of the file. */
const asOpened = (path: string) =>
  path
    .split(/[\\/]/)
    .map((part) => {
      const name = part.replace(/:.*$/s, "");
      return name === "." || name === ".." ? name : name.replace(/(?<![. ])[. ]+$/, "");
    })
    .join("/");

/** Whether a path names a file a guest never sees (GUEST_SECRET), in any spelling of it. */
export const guestSecret = (path: string): boolean => GUEST_SECRET.test(path) || GUEST_SECRET.test(asOpened(path));

/**
 * Whether a path, after following links, is a private file or is outside the folder. A missing file is neither.
 *
 * @param root - The folder the path starts in.
 * @param path - As asked, relative to it or absolute.
 */
export async function guestRealPrivate(root: string, path: string): Promise<boolean> {
  const file = await realpath(resolve(root, path)).catch(() => undefined);
  if (!file) return false;
  const rel = relative(await realpath(root).catch(() => resolve(root)), file);
  return isAbsolute(rel) || rel.split(sep).includes("..") || guestSecret(rel);
}

/** A folder or file address inside an error message. */
const LOCAL_PATH = /[A-Za-z]:[\\/]|\\\\|(^|[\s'"`(=])~?\/[^\s/]/;
/** What a guest or someone not signed in is told instead of an error that is not for them. */
export const GUEST_ERROR = "Something went wrong on the owner's computer.";

/** An error message safe to send to a guest: the generic one when it names a folder, else cleaned. */
export const publicError = (message: string): string => (LOCAL_PATH.test(message) ? GUEST_ERROR : cleanForShare(message));

/**
 * A guest's tools in a shared project (stage 3, read only): list, read and search the project's files, with secret
 * files left out of every answer and refused when asked for by name. Nothing writes, runs or reaches the network.
 *
 * @param tools - KesherAI's code tools (the ones named list_files, read_file and search are taken).
 * @returns The guest's tools.
 */
export function guestFileTools<T extends { spec: { name: string }; run(input: Record<string, unknown>, ctx: never): Promise<unknown> }>(tools: readonly T[]): T[] {
  const pathOf = (line: string) => line.split(/:\d+[:-]/)[0]!.split("  (")[0]!.trim();
  const clean = (out: unknown): unknown => {
    if (typeof out === "string") return out.split("\n").filter((l) => !guestSecret(pathOf(l))).join("\n");
    const o = out as { output?: unknown } | null;
    return o && typeof o.output === "string" ? { ...o, output: clean(o.output) } : out;
  };
  const PRIVATE = "This file is private to the project's owner.";
  return tools
    .filter((t) => t.spec.name === "list_files" || t.spec.name === "read_file" || t.spec.name === "search")
    .map((t) => ({
      ...t,
      async run(input: Record<string, unknown>, ctx: never) {
        const c = ctx as unknown as { workspace?: string } | undefined;
        const path = String(input.path ?? "").trim();
        if (path && (guestSecret(path) || (c?.workspace && (await guestRealPrivate(c.workspace, path))))) return PRIVATE;
        // Only the project's own folder: no folder opened to the chat some other way.
        return clean(await t.run(input, (c ? { ...c, extraRoots: [] } : c) as never));
      },
    }));
}

/** Google's device sign-in (as on a TV): no address of this computer is needed, the guest signs in at google.com/device. */
const GOOGLE_DEVICE = "https://oauth2.googleapis.com/device/code";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";

/**
 * Starts a guest's Google sign-in.
 *
 * @param fetcher - fetch.
 * @param clientId - The owner's OAuth client (TVs and Limited Input devices).
 * @returns The code to type at Google's address, and what KesherAI keeps to ask with.
 */
export async function googleStart(fetcher: typeof fetch, clientId: string): Promise<{ userCode: string; url: string; deviceCode: string; interval: number; expiresAt: number }> {
  const res = await fetcher(GOOGLE_DEVICE, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: clientId, scope: "email profile" }), redirect: "error", signal: AbortSignal.timeout(20_000) });
  const j = (await res.json().catch(() => ({}))) as { device_code?: unknown; user_code?: unknown; verification_url?: unknown; interval?: unknown; expires_in?: unknown; error?: unknown };
  if (!res.ok || typeof j.device_code !== "string" || typeof j.user_code !== "string") throw new Error(`Google refused to start the sign-in${typeof j.error === "string" ? ` (${j.error})` : ""}. Check the client in Settings.`);
  const url = typeof j.verification_url === "string" && /^https:\/\/(www\.)?google\.com\/device$/.test(j.verification_url) ? j.verification_url : "https://www.google.com/device";
  return { userCode: j.user_code.slice(0, 20), url, deviceCode: j.device_code, interval: Math.max(5, Number(j.interval) || 5), expiresAt: Date.now() + Math.min(1800, Number(j.expires_in) || 1800) * 1000 };
}

/**
 * Asks Google whether the guest finished signing in.
 *
 * @param fetcher - fetch.
 * @param client - The owner's OAuth client.
 * @param deviceCode - From googleStart.
 * @returns "wait", "gone" (denied or ended), or who signed in (Google's own id, the verified email, the name).
 */
export async function googlePoll(fetcher: typeof fetch, client: { clientId: string; clientSecret: string }, deviceCode: string): Promise<"wait" | "gone" | { sub: string; email: string; name: string }> {
  const res = await fetcher(GOOGLE_TOKEN, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: client.clientId, client_secret: client.clientSecret, code: deviceCode, grant_type: "http://oauth.net/grant_type/device/1.0" }), redirect: "error", signal: AbortSignal.timeout(20_000) });
  const j = (await res.json().catch(() => ({}))) as { id_token?: unknown; error?: unknown };
  if (j.error === "authorization_pending" || j.error === "slow_down") return "wait";
  if (!res.ok || typeof j.id_token !== "string") return "gone";
  // Straight from Google over TLS (not from the guest), so its claims are read without a signature check; the
  // audience and the verified email are checked.
  const claims = idTokenClaims(j.id_token);
  if (!claims || claims.aud !== client.clientId || claims.email_verified !== true || typeof claims.email !== "string" || typeof claims.sub !== "string") return "gone";
  return { sub: claims.sub, email: claims.email.toLowerCase(), name: typeof claims.name === "string" ? claims.name : claims.email.split("@")[0]! };
}

/** The claims of an ID token (its middle part), or undefined. */
export function idTokenClaims(idToken: string): Record<string, unknown> | undefined {
  try {
    const part = idToken.split(".")[1];
    const v = part ? (JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown) : undefined;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
