/**
 * The hub's logic as a plain class: sign-in, sessions, pairing, tickets, token rotation, revocation, presence, the
 * sealed relay and the Claude cloud path. The Durable Object (`hub-do.ts`) only turns HTTP and socket events into
 * calls here, so everything below is tested without a network or the Workers runtime.
 *
 * What it keeps: device rows (name, public key, token hash, last seen, reported state), sessions and pairings as hashes,
 * sealed messages until their ack, settings, and a metadata-only audit trail (docs/RESEARCH_LOG.md, "Kesher Cloud hub").
 */
import {
  DEFAULT_OPT_IN,
  cleanDeviceKind,
  exportPrivateJwk,
  generateHubKeys,
  HUB_LIMITS,
  importPrivateJwk,
  importPublicKey,
  keyFingerprint,
  CONNECTOR_LIMITS,
  CONNECTOR_RETRY_OPS,
  parseConnectorQuery,
  type ConnectorAnswer,
  type ConnectorQuery,
  openEnvelope,
  parseDeviceFrame,
  parseEnvelope,
  isHubId,
  randomB64url,
  sealMessage,
  sha256Hex,
  packResearch,
  researchKey,
  type ResearchSubmission,
  packDesign,
  designKey,
  type DesignSubmission,
  unpackJson,
  parseOutbox,
  applyOutbox,
  pullBatch,
  closeLease,
  closeDesignLease,
  pullDesigns,
  packCode,
  codeKey,
  closeCodeLease,
  pullCodes,
  type CodeSubmission,
  agentOf,
  AGENT_LIMITS,
  OUTBOX_PARTS,
  type AgentHubState,
  type LeaseEvent,
  type PullAnswer,
  type PullItem,
  type PullFormat,
  toB64url,
  fromB64url,
  type HubCryptoKey,
  type HubDeviceKind,
  type HubFrame,
  type HubPresence,
  type HubRefusal,
  type SealedEnvelope,
  type SealedKind,
} from "../../../packages/shared/src/hub.js";
import { offlineNoticeDue, offlineNoticeText } from "../../../packages/shared/src/pc-downtime.js";
import type { TailscaleDirect } from "../../../packages/shared/src/direct-path.js";
import { CachedStore } from "./cached-store.js";
import { claudeTrigger, fireText, type ClaudeTrigger, type FireResult } from "./claude-cloud.js";
import { deriveHmacKey, issueDeviceToken, SIGNED_TOKEN_PREFIX, verifyDeviceToken, type DeviceTokenClaims } from "./device-token.js";
import { ownerCheck, type GoogleClaims } from "./google.js";
import { ConnectorAuth } from "./oauth.js";
import { LIMITS, RateLimiter } from "./rate-limit.js";
import { GeminiTrace, type GeminiTraceEntry } from "./gemini-trace.js";
import { HubStorageError, storageCode } from "./storage-guard.js";
import { MemoryStore, type AuditRow, type DeviceRow, type HubStore, type QueuedRow } from "./store.js";
import { cleanPushSub, PUSH, sendNotice, sendPush, type StoredPushSub, type VapidKeys } from "./web-push.js";

/** The setting that holds the address finder's sealed addresses (one per phone topic). */
const BEACONS = "beacons";
/** A phone's beacon topic: `kai` and 40 hex characters (link-beacon.ts beaconTopic). */
const BEACON_TOPIC = /^kai[0-9a-f]{40}$/;
/** A sealed address is kept a day (the PC sends it again every 6 hours while its address stays). */
export const BEACON_TTL_MS = 24 * 3_600_000;
/** At most this many topics (the newest kept): one per paired phone, across the owner's PCs. */
const BEACON_MAX = 40;
/** A device's name when pairing gave none. */
const DEFAULT_NAME: Record<HubDeviceKind, string> = { pc: "PC", phone: "Phone", "claude-chat": "Claude chat", companion: "Kesher Companion" };

/** The Claude chat's fixed opt-in: it appears and reports agent activity, and accepts nothing. */
const CLAUDE_CHAT_OPT_IN = { ...DEFAULT_OPT_IN, reportActivity: true } as const;

const MIN = 60_000;
/** A Companion that polled within this long counts as on (it polls at least once a minute). */
const COMPANION_ONLINE_MS = 150_000;
/** Commands waiting for the Companion at once (each is a few hundred bytes and lives five minutes). */
const COMPANION_QUEUE_MAX = 5;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Times the hub works with. */
export const HUB_TIMES = {
  sessionIdle: 12 * HOUR,
  sessionMax: 30 * DAY,
  pairing: 5 * MIN,
  ticket: MIN,
  /** A device rotates its token after this (it is told so with each ticket). */
  rotateAfter: 30 * DAY,
  /** A token older than this is refused: the device pairs again. */
  tokenMax: 180 * DAY,
  audit: 30 * DAY,
  /** The cron's cleanup runs at most this often (the cron itself is hourly; an older 5-minute cron is skipped). */
  cleanupGap: 55 * MIN,
  /** ...and is skipped for up to this long when nothing that can expire was written since it last ran. Expired rows
   * are already refused when read, so cleaning later only frees space. */
  cleanupIdle: 6 * HOUR,
  /** A device's "connect" line is written to the audit log at most this often (phones reconnect a lot). */
  connectAudit: 10 * MIN,
} as const;

/** Rows the Durable Objects free plan lets the hub write per day (Cloudflare pricing page, 2026-11). */
export const FREE_ROWS_PER_DAY = 100_000;

/**
 * How the hub spends that quota. Every SQLite row written counts, and so does each index entry it touches (an
 * agent-activity batch cost about 10 rows with its ring trimming; a queued snapshot 4: insert and ack, each with its
 * index). So fast-changing state lives in the Durable Object's memory and only state that must survive is written:
 * - live agent activity: memory only (a ring per run; lost when the hub sleeps, the next batch carries the state again);
 * - busy, agents and last seen from heartbeats: memory, written when the device leaves and at most every 15 minutes;
 * - snapshots (task-inbox reports, approvals, board, quotas, command results): memory until acked; the ones a phone needs
 *   after the hub sleeps are saved as one settings row per phone, at most once a minute ({@link WRITE_PACE});
 * - progress notes: delivered to an online phone, never kept;
 * - socket tickets and `kh2_` device tokens: signed (HMAC), checked without storage;
 * - devices, settings, the newest audit lines and the queue size: read once per wake into memory (cached-store.ts);
 * - the cron's cleanup: at most hourly, and skipped while nothing that can expire was written (HUB_TIMES.cleanupGap).
 *
 * When storage refuses (the quota is used up), connected devices keep relaying live frames from memory, tickets and
 * diagnostics still answer; only what must be kept (a new pairing, a revoke, a message queued for a device that is
 * off) fails, with 503 `hub-storage-limit`.
 */
export const WRITE_PACE = {
  /** A device's last-seen time is written at most this often while it is connected (it is written when it leaves). */
  lastSeenMs: 15 * MIN,
  /** A phone's waiting snapshots are saved at most once per this. */
  snapshotMs: MIN,
  /** ...and not sooner than this after a change (a phone that is on acks first, so nothing is written). */
  snapshotDelayMs: 5_000,
  /** Snapshots kept for one device (the oldest go first). */
  snapshotsPerDevice: 200,
  /** Characters of snapshots kept for one device (a settings row holds up to 2 MB). */
  snapshotChars: 1_000_000,
} as const;

/** Kinds kept in memory only, never in the queue table: each one carries a whole state, and the next replaces it. */
const LIVE_KINDS: ReadonlySet<SealedKind> = new Set<SealedKind>(["progress", "inbox_task", "approvals", "board", "quotas", "claude_work", "command_result", "taskchat_partial"]);
/** Of those, kinds delivered only to a recipient that is on now, never kept (a progress note, a task chat reply being written). */
const UNKEPT_KINDS: ReadonlySet<SealedKind> = new Set<SealedKind>(["progress", "taskchat_partial"]);
/** Of those, kinds a phone that is off still needs when it comes on, so they are saved (paced) past the hub's sleep. */
const SAVED_KINDS: ReadonlySet<SealedKind> = new Set<SealedKind>(["inbox_task", "approvals", "command_result"]);
/** Of those, kinds whose newest message replaces the older one from the same sender (a full snapshot each time). */
const REPLACING_KINDS: ReadonlySet<SealedKind> = new Set<SealedKind>(["approvals", "board", "quotas", "claude_work"]);

/** Sockets of connected devices, as the Durable Object has them. */
export interface DeviceSockets {
  /** Sends a frame to every socket of a device; false when it has none. */
  send(deviceId: string, frame: HubFrame): boolean;
  isOnline(deviceId: string): boolean;
  close(deviceId: string, code: number, reason: string): void;
  closeAll(code: number, reason: string): void;
}

/** The hub's setup values (Worker secrets). */
export interface HubConfig {
  allowedEmail?: string;
  /** The hub's ECDH private key as JWK text (for the Claude cloud path). */
  hubPrivateJwk?: string;
  /** `HUB_TOKEN_SECRET`: a plain random secret (32+ characters) that device tokens and socket tickets are signed from,
   * with no storage read at all. Tokens signed before it was set still work and are swapped for new ones. */
  tokenSecret?: string;
  claude?: { triggerId?: string; token?: string };
  /** Web Push (VAPID keys and contact); without it the page offers no notifications. */
  vapid?: VapidKeys;
}

/** What the hub needs from outside. */
export interface HubDeps {
  store: HubStore;
  sockets: DeviceSockets;
  config: HubConfig;
  /** Verifies a Google ID token (throws when it is not valid). */
  verifyIdToken: (token: string) => Promise<GoogleClaims>;
  /** Fires the Claude scheduled task. */
  fireClaude: (text: string, trigger: ClaudeTrigger) => Promise<FireResult>;
  /** Calls a push service (tests pass their own; default the Worker's fetch). */
  fetchPush?: typeof fetch;
  now?: () => number;
  /** Runs a function later (default: an unref'd setTimeout; tests pass their own). */
  schedule?: (fn: () => void, ms: number) => void;
  /** Told about each skipped best-effort write (the Durable Object puts it in its diagnostics ring). */
  warn?: (message: string) => void;
}

/** An HTTP-style failure: the status and a short message (never echoing input). */
export interface HubError {
  status: 400 | 401 | 403 | 404 | 409 | 410 | 429 | 503;
  error: string;
}

const fail = (status: HubError["status"], error: string): HubError => ({ status, error });

/** Whether a value is a {@link HubError}. */
export function isHubError(x: unknown): x is HubError {
  return !!x && typeof x === "object" && "status" in x && "error" in x;
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** A pairing code like "ABCD-EFGH" (no 0/O, 1/I), about 40 bits. */
function newCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const c = Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
  return `${c.slice(0, 4)}-${c.slice(4)}`;
}

/** The code as typed (any case, with or without the dash or spaces). */
function normalCode(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Where a device's push subscription is kept (in settings, deleted with the device). */
function pushKey(deviceId: string): string {
  return `push:${deviceId}`;
}

/** Where a phone's waiting snapshots are saved (one row per device; deleted with the device). */
function pendingKey(deviceId: string): string {
  return `pending:${deviceId}`;
}

/** Where a PC's last "waiting for you" count is kept (a number it already sends in clear; deleted with the device). */
function waitingKey(deviceId: string): string {
  return `waiting:${deviceId}`;
}

/** Tasks the Claude connector sent (ids, target and time only; never the text), newest last. */
const CONNECTOR_TASKS = "connectorTasks";

/** The Gemini connector's row (docs/GEMINI_MCP.md): the hash of its secret address, never the secret itself. */
const GEMINI_CONNECTOR = "geminiConnector";
/** Settings flag: the one-time cleanup of Gemini OAuth connections with the full scope ran (30.11). */
const GEMINI_OAUTH_FIX = "migrated:geminiOauthScope1";

/** The last research keys seen (SHA-256 of title and report), to answer a repeated submission without sending it again. */
/** What a Gemini connector submission did: where it went, or an error in words. */
export type GeminiSubmitResult = { subId: string; pc: string; delivered: boolean; parts: number; duplicate: boolean } | { error: string };
const RESEARCH_SEEN = "researchSeen";

/**
 * The research agents' state (research-agents.ts): the outbox the Gemini connector's PC shared (prompt texts it chose to
 * publish, privacy-scanned there), the leases and the done ids. Cleared when the connector is made again or revoked.
 */
const RESEARCH_AGENTS = "researchAgents";

/** The Gemini connector as the hub keeps it: who made it and when it was last used (counts and times only). */
export interface GeminiConnectorRow {
  /** SHA-256 of the secret in the address. */
  hash: string;
  /** The PC that made it: every submission is sealed to this PC. */
  deviceId: string;
  createdAt: number;
  lastAt?: number;
  submissions: number;
}

/** What a PC sees of its Gemini connector (no secret: it is shown once, when made). */
export interface GeminiConnectorStatus {
  on: boolean;
  /** Whether this PC made it (another PC's connector sends its results there). */
  mine: boolean;
  createdAt?: number;
  lastAt?: number;
  submissions: number;
  /** Gemini's last connection attempts (shapes only; only in the `status` answer to the connector's PC). */
  trace?: GeminiTraceEntry[];
}

/** One task the Claude connector sent, as the hub remembers it. */
export interface ConnectorTaskRow {
  /** The sealed envelope's id (to see whether the PC took it yet). */
  envId: string;
  taskId: string;
  to: string;
  executor: "pc-local" | "pc-antigravity";
  at: number;
}

/** What the connector's `send_task` asks for. */
export interface ConnectorTaskRequest {
  title: string;
  spec: string;
  /** A PC's id or name; empty: the one PC that takes tasks. */
  device?: string;
  executor: "pc-local" | "pc-antigravity";
}

/** The hub. One instance lives in the Durable Object. */
export class Hub {
  readonly limits: RateLimiter;
  /** The store, with devices, settings and recent audit lines in memory. */
  private readonly store: CachedStore;
  private readonly sockets: DeviceSockets;
  private readonly now: () => number;
  private hubKey?: Promise<{ privateKey: HubCryptoKey; publicKey: string } | undefined>;
  /** The hub's own key as JWK text when it is kept in storage (read or made by {@link ownKey}). */
  private ownJwk?: string;
  /** The Claude connector's OAuth (oauth.ts): registered clients, codes and "Connected apps". */
  readonly connector: ConnectorAuth;
  /** Gemini's last connection attempts, as shapes only (gemini-trace.ts); shown to the Gemini connector's PC. */
  readonly geminiTrace: GeminiTrace;
  private readonly schedule: (fn: () => void, ms: number) => void;
  /**
   * Live agent activity, in memory only (see {@link WRITE_PACE}). Order numbers start at the wake-up time in ms, so a
   * phone's `since` from before the hub slept never hides newer batches.
   */
  private readonly agentRing: MemoryStore;
  /** Heartbeat state per device (busy, agents, last seen), newer than its stored row. */
  private readonly live = new Map<string, Pick<DeviceRow, "busy" | "agents"> & { lastSeen: number }>();
  /**
   * Each PC's tailnet-only addresses from its hello (direct-path.ts), in memory only: never written (no storage rows
   * used), and sent again by the PC on every connect. Phones use them as the backup path when this hub is down.
   */
  private readonly directs = new Map<string, TailscaleDirect>();
  /** Snapshots waiting for each device's ack, oldest first (loaded from its settings row on first use). */
  private readonly pending = new Map<string, QueuedRow[]>();
  /** What is saved for each device now (to skip a write that changes nothing), when it was saved, and its timer. */
  private readonly savedText = new Map<string, string | undefined>();
  private readonly savedAt = new Map<string, number>();
  private readonly saveDue = new Set<string>();
  /** The key socket tickets are signed with, and the ticket nonces already used (until they expire). */
  private ticketKey?: Promise<HubCryptoKey>;
  private readonly usedTickets = new Map<string, number>();
  /** The device each live ticket was issued to (by nonce): lets a socket open while storage refuses reads. */
  private readonly ticketDevices = new Map<string, { row: DeviceRow; until: number }>();
  /** The key `kh2_` device tokens are signed with, per secret text it was derived from. */
  private tokenKey?: { from: string; key: Promise<HubCryptoKey> };
  private oldTokenKey?: { from: string; key: Promise<HubCryptoKey> };
  /** Tokens (by hash) that were signed with the legacy key: their next ticket asks the device to rotate. */
  private readonly legacyTokens = new Set<string>();
  /** Devices revoked (in memory; also saved in the `revokedIds` setting when storage takes it). */
  private readonly revoked = new Set<string>();
  /** When the cleanup last ran (in memory: after a wake it runs on the next cron), and the store's count of rows
   * that can expire at that time. */
  private cleanedAt = -Infinity;
  private cleanedWrites = 0;
  /** When each device's "connect" was last audited. */
  private readonly connectAudited = new Map<string, number>();

  /** @param deps - Storage, sockets, setup values and the outside calls. */
  constructor(private readonly deps: HubDeps) {
    this.store = deps.store instanceof CachedStore ? deps.store : new CachedStore(deps.store);
    this.sockets = deps.sockets;
    this.now = deps.now ?? Date.now;
    this.limits = new RateLimiter(this.now);
    this.schedule =
      deps.schedule ??
      ((fn, ms) => {
        const timer = setTimeout(fn, ms) as { unref?: () => void };
        timer.unref?.();
      });
    this.agentRing = new MemoryStore(this.now());
    this.connector = new ConnectorAuth(this.store, this.now, (action, grantId) => this.audit(action, grantId ? { deviceId: grantId } : {}));
    this.geminiTrace = new GeminiTrace(this.store, this.now);
    this.migrateOnce();
  }

  /**
   * One-time fixes, each run once per hub (a settings flag), on the first start after a deploy. Never throws: a
   * storage refusal (the daily write limit) only delays it to the next start.
   */
  private migrateOnce(): void {
    try {
      // 30.11: Gemini's OAuth clients got the full `hub` scope before audiences; such connections end (count only).
      if (!this.store.getSetting(GEMINI_OAUTH_FIX)) {
        const n = this.connector.revokeGeminiFullScope();
        this.store.setSetting(GEMINI_OAUTH_FIX, String(this.now()));
        console.log(`hub: Gemini full-scope OAuth cleanup ended ${n} connection(s)`);
      }
    } catch (e) {
      console.warn(`hub: one-time fix skipped (${e instanceof Error ? e.message : String(e)})`);
    }
  }

  // ---- audit and helpers ----

  /** Salted, shortened hash of an IP (the salt is made once and kept in settings). */
  async ipHash(ip: string): Promise<string> {
    let salt = this.store.getSetting("ipSalt");
    if (!salt) {
      salt = randomB64url(16);
      this.store.setSetting("ipSalt", salt);
    }
    return (await sha256Hex(`${salt}|${ip}`)).slice(0, 16);
  }

  private audit(action: string, extra: Omit<AuditRow, "ts" | "action"> = {}): void {
    this.bestEffort(() => this.store.audit({ ts: this.now(), action, ...extra }));
  }

  /** A setting, or undefined when storage refuses to read it (a switch then reads as off). */
  private softSetting(key: string): string | undefined {
    try {
      return this.store.getSetting(key);
    } catch (e) {
      if (!storageCode(e)) throw e;
      return undefined;
    }
  }

  /** A device row with its best-effort write: memory keeps it when storage refuses. */
  private saveDeviceSoft(row: DeviceRow): void {
    try {
      this.store.putDevice(row);
    } catch (e) {
      this.store.remember(row);
      this.bestEffort(() => {
        throw e;
      });
    }
  }

  /**
   * A write that may fail without failing the request (an audit line, a last-seen time, a paced save): when storage
   * refuses (the daily quota is used up), the hub keeps working from memory.
   */
  private bestEffort(write: () => void): void {
    try {
      write();
    } catch (e) {
      const text = `a write was skipped (${e instanceof Error ? e.message : String(e)})`.slice(0, 300);
      console.warn(`hub: ${text}`);
      this.deps.warn?.(text);
    }
  }

  /** A device's row with its newer heartbeat state from memory. */
  private withLive(d: DeviceRow): DeviceRow {
    const l = this.live.get(d.id);
    return l ? { ...d, busy: l.busy, agents: l.agents, lastSeen: Math.max(l.lastSeen, d.lastSeen ?? 0) } : d;
  }

  /**
   * The hub's own key pair (for the one message type sealed to the hub, the cloud path): the `HUB_PRIVATE_KEY`
   * secret when one is set, otherwise a key the hub makes on first use and keeps in its own storage (so setting up a
   * hub from the dashboard needs no command line).
   */
  private ownKey(): Promise<{ privateKey: HubCryptoKey; publicKey: string } | undefined> {
    if (this.hubKey) return this.hubKey;
    const made = (async () => {
      try {
        if (this.deps.config.hubPrivateJwk) return await importPrivateJwk(this.deps.config.hubPrivateJwk);
        // A refused read throws here: no key this time (never a new key over the kept one), and the next call tries again.
        let jwk = this.store.getSetting("hubKey");
        if (!jwk) {
          const fresh = await exportPrivateJwk((await generateHubKeys(true)).privateKey);
          jwk = fresh;
          // A refused write (the daily quota) keeps the key in memory until the hub sleeps: the welcome still carries it.
          this.bestEffort(() => this.store.setSetting("hubKey", fresh));
        }
        this.ownJwk = jwk;
        return await importPrivateJwk(jwk);
      } catch {
        return undefined;
      }
    })();
    this.hubKey = made;
    void made.then((k) => {
      if (!k && this.hubKey === made) this.hubKey = undefined;
    });
    return made;
  }

  /** The Claude path's trigger when it is set up, the hub key exists, and it is not switched off. */
  private async cloudTrigger(): Promise<ClaudeTrigger | undefined> {
    if (this.softSetting("cloudOff") === "1") return undefined;
    if (!(await this.ownKey())) return undefined;
    return claudeTrigger(this.deps.config.claude ?? {});
  }

  /** Whether the hub is paused (kill switch 1: no routing, no device sockets). */
  get paused(): boolean {
    return this.softSetting("paused") === "1";
  }

  // ---- sign-in and sessions ----

  /**
   * Signs the owner in with a Google ID token: only the pinned account (or, before the pin, the allowed email).
   *
   * @param idToken - From the Google button.
   * @param ip - The caller's IP (only its salted hash is kept).
   * @returns The new session id (for the cookie), or an error.
   */
  async signIn(idToken: string, ip: string): Promise<{ session: string } | HubError> {
    const ipHash = await this.ipHash(ip);
    if (!this.limits.take(`signIn:${ipHash}`, LIMITS.signIn)) return fail(429, "Too many tries.");
    let claims: GoogleClaims;
    try {
      claims = await this.deps.verifyIdToken(idToken);
    } catch {
      this.audit("signin-refused", { ipHash });
      return fail(403, "Not allowed.");
    }
    const verdict = ownerCheck(claims, this.deps.config.allowedEmail, this.store.getSetting("ownerSub"));
    if (verdict === "refuse") {
      this.audit("signin-refused", { ipHash });
      return fail(403, "Not allowed.");
    }
    if (verdict === "pin") {
      this.store.setSetting("ownerSub", claims.sub);
      this.audit("owner-pinned", { ipHash });
    }
    const session = randomB64url(32);
    const t = this.now();
    this.store.putSession({ hash: await sha256Hex(session), createdAt: t, lastUsed: t });
    this.audit("signin", { ipHash });
    return { session };
  }

  /**
   * Checks a session cookie (12 hours idle, 30 days at most).
   *
   * @param session - The cookie value.
   * @returns Whether it is a live session.
   */
  async checkSession(session: string | undefined): Promise<boolean> {
    if (!session || session.length > 100) return false;
    const hash = await sha256Hex(session);
    const s = this.store.session(hash);
    const t = this.now();
    if (!s || t - s.lastUsed > HUB_TIMES.sessionIdle || t - s.createdAt > HUB_TIMES.sessionMax) {
      if (s) this.store.deleteSession(hash);
      return false;
    }
    if (t - s.lastUsed > 5 * MIN) this.store.putSession({ ...s, lastUsed: t });
    return true;
  }

  /** Ends one session. */
  async signOut(session: string): Promise<void> {
    this.store.deleteSession(await sha256Hex(session));
  }

  // ---- pairing (RFC 8628 style) ----

  /**
   * A device asks to pair: it gets a short code to show, and a secret to poll with.
   *
   * @param ip - The caller's IP.
   * @param req - The device's public key, kind and suggested name.
   * @returns The code, poll secret, lifetime and the device key's fingerprint.
   */
  async pairStart(ip: string, req: { publicKey?: unknown; kind?: unknown; name?: unknown }): Promise<{ code: string; pollSecret: string; expiresIn: number; fingerprint: string } | HubError> {
    const ipHash = await this.ipHash(ip);
    if (!this.limits.take(`pairStart:${ipHash}`, LIMITS.pairStart)) return fail(429, "Too many tries.");
    if (this.paused) return fail(503, "The hub is paused.");
    const publicKey = typeof req.publicKey === "string" ? req.publicKey : "";
    try {
      await importPublicKey(publicKey);
    } catch {
      return fail(400, "A device key is needed.");
    }
    const kind: HubDeviceKind = cleanDeviceKind(req.kind);
    const name = (typeof req.name === "string" ? req.name.trim() : "").slice(0, HUB_LIMITS.nameChars) || DEFAULT_NAME[kind];
    const t = this.now();
    if (this.store.pairingCount(t) >= 20) return fail(429, "Too many pairings waiting.");
    const code = newCode();
    const pollSecret = randomB64url(32);
    this.store.putPairing({ codeHash: await sha256Hex(normalCode(code)), pollHash: await sha256Hex(pollSecret), publicKey, kind, name, expiresAt: t + HUB_TIMES.pairing, approved: false });
    this.audit("pair-start", { ipHash });
    return { code, pollSecret, expiresIn: HUB_TIMES.pairing / 1000, fingerprint: await keyFingerprint(publicKey) };
  }

  /**
   * The owner (signed in) looks a code up before approving it: the device's kind, name and key fingerprint, so he can
   * compare the fingerprint with the device's screen first (the hub page's "compare, then connect" step).
   *
   * @param code - The code as typed.
   * @returns The waiting device's kind, name and fingerprint, or an error.
   */
  async pairPeek(code: unknown): Promise<{ kind: HubDeviceKind; name: string; fingerprint: string } | HubError> {
    if (!this.limits.take("pairApprove", LIMITS.pairApprove)) return fail(429, "Too many tries.");
    const c = typeof code === "string" ? normalCode(code) : "";
    if (c.length !== 8) return fail(400, "Type the 8-character code.");
    const p = this.store.pairingByCode(await sha256Hex(c));
    if (!p || p.expiresAt <= this.now()) return fail(404, "That code is not waiting (expired or already used).");
    if (p.approved) return fail(409, "That code was already approved.");
    return { kind: p.kind, name: p.name, fingerprint: await keyFingerprint(p.publicKey) };
  }

  /**
   * The owner (signed in) approves a code he sees on the device; he compares the fingerprint on both screens.
   *
   * @param code - The code as typed.
   * @param name - The name he gives the device (optional).
   * @returns The device's kind, name and key fingerprint, or an error.
   */
  async pairApprove(code: unknown, name?: unknown): Promise<{ kind: HubDeviceKind; name: string; fingerprint: string } | HubError> {
    if (!this.limits.take("pairApprove", LIMITS.pairApprove)) return fail(429, "Too many tries.");
    const c = typeof code === "string" ? normalCode(code) : "";
    if (c.length !== 8) return fail(400, "Type the 8-character code.");
    const codeHash = await sha256Hex(c);
    const p = this.store.pairingByCode(codeHash);
    if (!p || p.expiresAt <= this.now()) return fail(404, "That code is not waiting (expired or already used).");
    if (p.approved) return fail(409, "That code was already approved.");
    const given = typeof name === "string" ? name.trim().slice(0, HUB_LIMITS.nameChars) : "";
    this.store.putPairing({ ...p, approved: true, name: given || p.name });
    this.audit("pair-approve");
    return { kind: p.kind, name: given || p.name, fingerprint: await keyFingerprint(p.publicKey) };
  }

  /**
   * The device polls; once approved it gets its device token, once (only the token's hash is kept).
   *
   * @param ip - The caller's IP.
   * @param pollSecret - The secret from {@link pairStart}.
   * @returns pending / expired, or the new device id, token and the hub's public key.
   */
  async pairPoll(ip: string, pollSecret: unknown): Promise<{ status: "pending" } | { status: "paired"; deviceId: string; token: string; hubKey: string } | HubError> {
    const ipHash = await this.ipHash(ip);
    if (!this.limits.take(`pairPoll:${ipHash}`, LIMITS.pairPoll)) return fail(429, "Too many tries.");
    if (typeof pollSecret !== "string" || pollSecret.length > 100) return fail(400, "Bad request.");
    const p = this.store.pairingByPoll(await sha256Hex(pollSecret));
    if (!p || p.expiresAt <= this.now()) return fail(410, "The pairing expired; start again.");
    if (!p.approved) return { status: "pending" };
    this.store.deletePairing(p.codeHash);
    const t = this.now();
    const deviceId = `d${randomB64url(12)}`;
    const token = await this.newToken({ deviceId, kind: p.kind, issuedAt: t });
    this.store.putDevice({ id: deviceId, name: p.name, kind: p.kind, publicKey: p.publicKey, tokenHash: await sha256Hex(token), tokenIssuedAt: t, createdAt: t, busy: false, optIn: { ...(p.kind === "claude-chat" ? CLAUDE_CHAT_OPT_IN : DEFAULT_OPT_IN) }, agents: [] });
    this.audit("pair-done", { deviceId, ipHash });
    this.broadcastPresence();
    return { status: "paired", deviceId, token, hubKey: (await this.ownKey())?.publicKey ?? "" };
  }

  // ---- device tokens, tickets, rotation, revocation ----

  /**
   * The secret `kh2_` tokens are signed from: the `HUB_PRIVATE_KEY` secret (survives restarts, never stored), else the
   * key the hub made and keeps in its settings (read once per wake). Undefined when neither can be had.
   */
  private tokenSecret(): string | undefined {
    const set = this.deps.config.tokenSecret;
    return (set && set.length >= 32 ? set : undefined) || this.legacyTokenSecret();
  }

  /** The secret tokens were signed from before `HUB_TOKEN_SECRET` was set (still accepted, then rotated). */
  private legacyTokenSecret(): string | undefined {
    return this.deps.config.hubPrivateJwk || this.ownJwk || this.softSetting("hubKey");
  }

  /** The legacy HMAC key, only when `HUB_TOKEN_SECRET` replaced it (else undefined: the main key is the legacy one). */
  private legacyTokenKey(): Promise<HubCryptoKey> | undefined {
    const set = this.deps.config.tokenSecret;
    if (!set || set.length < 32) return undefined;
    const from = this.legacyTokenSecret();
    if (!from) return undefined;
    if (this.oldTokenKey?.from !== from) this.oldTokenKey = { from, key: deriveHmacKey(from, "device-token-v2") };
    return this.oldTokenKey.key;
  }

  /** The HMAC key for `kh2_` tokens (derived with HKDF; see device-token.ts), or undefined without a secret. */
  private deviceTokenKey(): Promise<HubCryptoKey> | undefined {
    const from = this.tokenSecret();
    if (!from) return undefined;
    if (this.tokenKey?.from !== from) this.tokenKey = { from, key: deriveHmacKey(from, "device-token-v2") };
    return this.tokenKey.key;
  }

  /** A new device token: signed (`kh2_`) when the hub has its key, else a random `kh_` token (a hub without one yet). */
  private async newToken(claims: DeviceTokenClaims): Promise<string> {
    const key = await this.ownKey().then(() => this.deviceTokenKey());
    return key ? issueDeviceToken(await key, claims) : `kh_${randomB64url(32)}`;
  }

  /** Revoked device ids: the ones in memory and the saved list (when storage lets it be read). */
  private isRevoked(deviceId: string): boolean {
    if (this.revoked.has(deviceId)) return true;
    try {
      const saved = JSON.parse(this.softSetting("revokedIds") ?? "[]") as unknown;
      return Array.isArray(saved) && saved.includes(deviceId);
    } catch {
      return false;
    }
  }

  /**
   * The device a bearer token belongs to, unless the token is too old. A signed `kh2_` token is checked without storage
   * (signature, the revoked list, then the device row from memory); when storage refuses and the device is not in
   * memory, a stand-in row from the token's claims lets it get a ticket and relay (without a public key it is never
   * listed in presence or sent anything). Old `kh_` tokens, and any token whose signature cannot be checked, are looked
   * up by their hash (in memory once the devices are loaded).
   */
  async deviceForToken(bearer: string | undefined): Promise<DeviceRow | undefined> {
    if (!bearer || bearer.length > 200) return undefined;
    const signed = bearer.startsWith(SIGNED_TOKEN_PREFIX);
    if (!signed && (!bearer.startsWith("kh_") || bearer.length > 100)) return undefined;
    const hash = await sha256Hex(bearer);
    const t = this.now();
    const key = signed ? this.deviceTokenKey() : undefined;
    let claims = key ? await verifyDeviceToken(await key, bearer) : undefined;
    if (!claims && signed) {
      const old = this.legacyTokenKey();
      claims = old ? await verifyDeviceToken(await old, bearer) : undefined;
      if (claims) this.legacyTokens.add(hash);
    }
    if (claims) {
      if (this.isRevoked(claims.deviceId) || t - claims.issuedAt > HUB_TIMES.tokenMax) return undefined;
      let d: DeviceRow | undefined;
      try {
        d = this.store.device(claims.deviceId);
      } catch (e) {
        if (!storageCode(e)) throw e;
        return Hub.standIn(claims);
      }
      // A stand-in kept from an earlier call (storage still refusing) matches by the issue time it was made from.
      if (d && !Hub.reachable(d)) return d.tokenIssuedAt === claims.issuedAt ? d : undefined;
      // The row's hash is the token now in use: a rotated (older) token no longer matches.
      return d && d.tokenHash === hash && t - d.tokenIssuedAt <= HUB_TIMES.tokenMax ? d : undefined;
    }
    const d = this.store.deviceByTokenHash(hash);
    if (!d || t - d.tokenIssuedAt > HUB_TIMES.tokenMax) return undefined;
    return d;
  }

  /** A device row made only from a signed token's claims (no public key: see {@link deviceForToken}). */
  private static standIn(c: DeviceTokenClaims): DeviceRow {
    return { id: c.deviceId, name: DEFAULT_NAME[c.kind], kind: c.kind, publicKey: "", tokenHash: "", tokenIssuedAt: c.issuedAt, createdAt: c.issuedAt, busy: false, optIn: { ...(c.kind === "claude-chat" ? CLAUDE_CHAT_OPT_IN : DEFAULT_OPT_IN) }, agents: [] };
  }

  /** Whether a device can be listed and sent to (a stand-in from token claims has no public key). */
  private static reachable(d: DeviceRow): boolean {
    return d.publicKey !== "";
  }

  /**
   * The HMAC key socket tickets are signed with: made once and kept in settings; when storage refuses the write (the
   * daily quota), a key in memory serves until the hub sleeps (a ticket lives 60 seconds, so nothing breaks).
   */
  private signingKey(): Promise<HubCryptoKey> {
    // With the HUB_PRIVATE_KEY secret the key is derived from it: nothing to read or write.
    const set = this.deps.config.tokenSecret;
    if (set && set.length >= 32) return (this.ticketKey ??= deriveHmacKey(set, "socket-ticket-v1"));
    if (this.deps.config.hubPrivateJwk) return (this.ticketKey ??= deriveHmacKey(this.deps.config.hubPrivateJwk, "socket-ticket-v1"));
    this.ticketKey ??= (async () => {
      let raw = this.softSetting("ticketKey");
      if (!raw) {
        raw = randomB64url(32);
        const made = raw;
        this.bestEffort(() => this.store.setSetting("ticketKey", made));
      }
      return crypto.subtle.importKey("raw", new TextEncoder().encode(raw), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    })();
    return this.ticketKey;
  }

  /** The signed part of a ticket. */
  private static ticketText(deviceId: string, exp: string, nonce: string): string {
    return `kt1.${deviceId}.${exp}.${nonce}`;
  }

  /**
   * Exchanges the device token for a one-use, 60-second socket ticket, so the long-lived token never appears in a URL
   * or a log. The ticket is signed (HMAC-SHA-256 over device, expiry and a random nonce) and checked without storage,
   * so a PC can connect even on a day the storage quota is used up.
   *
   * @param bearer - The device token.
   * @returns The ticket, and whether the token is due to rotate (also when an old `kh_` token can become a signed one).
   */
  async issueTicket(bearer: string | undefined): Promise<{ ticket: string; rotateDue: boolean } | HubError> {
    const d = await this.deviceForToken(bearer);
    if (!d) return fail(401, "Unknown device.");
    if (!this.limits.take(`ticket:${d.id}`, LIMITS.ticket)) return fail(429, "Too many tries.");
    if (this.paused) return fail(503, "The hub is paused.");
    const t = this.now();
    const nonce = randomB64url(18);
    const head = Hub.ticketText(d.id, String(t + HUB_TIMES.ticket), nonce);
    const sig = toB64url(await crypto.subtle.sign("HMAC", await this.signingKey(), new TextEncoder().encode(head)));
    for (const [n, x] of this.ticketDevices) if (x.until <= t) this.ticketDevices.delete(n);
    this.ticketDevices.set(nonce, { row: d, until: t + HUB_TIMES.ticket });
    const upgrade = (!bearer!.startsWith(SIGNED_TOKEN_PREFIX) && !!this.deviceTokenKey()) || this.legacyTokens.has(await sha256Hex(bearer!));
    return { ticket: `${head}.${sig}`, rotateDue: upgrade || t - d.tokenIssuedAt > HUB_TIMES.rotateAfter };
  }


  /**
   * Uses a socket ticket (once: its nonce is remembered in memory until the ticket expires).
   *
   * @param ticket - From {@link issueTicket}.
   * @returns The device, or undefined when the ticket is unknown, used or expired.
   */
  async takeTicket(ticket: string | null): Promise<DeviceRow | undefined> {
    if (!ticket || ticket.length > 200) return undefined;
    const m = /^kt1\.(d[\w-]{1,64})\.(\d{1,15})\.([\w-]{16,40})\.([\w-]{43})$/.exec(ticket);
    if (!m) return undefined;
    const [, deviceId, exp, nonce, sig] = m as unknown as [string, string, string, string, string];
    const t = this.now();
    for (const [n, until] of this.usedTickets) if (until <= t) this.usedTickets.delete(n);
    if (Number(exp) <= t || this.usedTickets.has(nonce)) return undefined;
    let ok = false;
    try {
      ok = await crypto.subtle.verify("HMAC", await this.signingKey(), fromB64url(sig), new TextEncoder().encode(Hub.ticketText(deviceId, exp, nonce)));
    } catch {
      return undefined;
    }
    if (!ok) return undefined;
    this.usedTickets.set(nonce, Number(exp));
    const issued = this.ticketDevices.get(nonce)?.row;
    this.ticketDevices.delete(nonce);
    try {
      return this.store.device(deviceId);
    } catch (e) {
      // Storage refused the read and the device is not in memory: the row the ticket was issued for stands in (the
      // device was checked a moment ago), and is kept in memory for its frames until storage answers again.
      if (!storageCode(e) || !issued) throw e;
      this.store.remember(issued);
      return issued;
    }
  }

  /**
   * The device replaces its own token (every 30 days, or once to move from `kh_` to a signed `kh2_` token); the old
   * one stops working at once.
   *
   * @param bearer - The current token.
   * @returns The new token.
   */
  async rotateToken(bearer: string | undefined): Promise<{ token: string } | HubError> {
    const d = await this.deviceForToken(bearer);
    if (!d) return fail(401, "Unknown device.");
    if (!this.limits.take(`ticket:${d.id}`, LIMITS.ticket)) return fail(429, "Too many tries.");
    if (!Hub.reachable(d)) throw new HubStorageError("hub-storage-limit", new Error("the device row could not be read"));
    // Strictly newer than the current token, so a new signed token never equals the old one.
    const t = Math.max(this.now(), d.tokenIssuedAt + 1);
    const token = await this.newToken({ deviceId: d.id, kind: d.kind, issuedAt: t });
    // Must be kept: when storage refuses, this throws (503) and the device keeps its current token.
    this.store.putDevice({ ...d, tokenHash: await sha256Hex(token), tokenIssuedAt: t });
    this.audit("token-rotated", { deviceId: d.id });
    return { token };
  }

  /**
   * Removes a device: its token and queued messages go, its socket closes at once.
   *
   * @param deviceId - The device.
   * @returns Whether it existed.
   */
  revoke(deviceId: string): boolean {
    if (!this.store.device(deviceId)) return false;
    this.store.deleteDevice(deviceId);
    this.noteRevoked([deviceId]);
    this.store.setSetting(pushKey(deviceId), undefined);
    this.store.setSetting(waitingKey(deviceId), undefined);
    if (this.geminiRow()?.deviceId === deviceId) {
      this.store.setSetting(GEMINI_CONNECTOR, undefined);
      this.connector.revokeAudience("gemini");
    }
    this.store.dropQueueFor(deviceId);
    this.dropPending(deviceId);
    for (const list of this.pending.values()) list.splice(0, list.length, ...list.filter((q) => q.from !== deviceId));
    this.live.delete(deviceId);
    this.agentRing.dropAgentEventsFor(deviceId);
    this.store.dropAgentEventsFor(deviceId);
    this.sockets.send(deviceId, { t: "revoked" });
    this.sockets.close(deviceId, 4001, "revoked");
    this.audit("revoke", { deviceId });
    this.broadcastPresence();
    return true;
  }

  // ---- kill switches ----

  /**
   * Kill switch 1: pause stops routing and closes device sockets (data kept); resume lets them back.
   *
   * @param paused - Pause or resume.
   */
  setPaused(paused: boolean): void {
    this.store.setSetting("paused", paused ? "1" : undefined);
    this.audit(paused ? "pause" : "resume");
    if (paused) {
      for (const d of this.store.devices()) this.sockets.send(d.id, { t: "pause", paused: true });
      this.sockets.closeAll(4002, "paused");
    }
  }

  /**
   * Switches the Claude cloud path off or on (the token itself is deleted at claude.ai, outside the hub).
   *
   * @param off - Off or on.
   */
  setCloudOff(off: boolean): void {
    this.store.setSetting("cloudOff", off ? "1" : undefined);
    this.audit(off ? "cloud-off" : "cloud-on");
  }

  /**
   * Remembers revoked devices, so their signed tokens are refused even before the device rows can be read: in memory,
   * and in the `revokedIds` setting (the newest 200) when storage takes the write.
   */
  private noteRevoked(ids: string[]): void {
    for (const id of ids) this.revoked.add(id);
    this.bestEffort(() => {
      let saved: unknown = [];
      try {
        saved = JSON.parse(this.store.getSetting("revokedIds") ?? "[]");
      } catch {
        // A damaged list is replaced.
      }
      const list = [...new Set([...(Array.isArray(saved) ? saved.filter((x): x is string => typeof x === "string") : []), ...ids])].slice(-200);
      this.store.setSetting("revokedIds", JSON.stringify(list));
    });
  }

  /** Kill switch 2: sign out everywhere, revoke every device and every Claude connection, drop every queued message. */
  killAll(): void {
    this.store.deleteAllSessions();
    const all = this.store.devices();
    this.noteRevoked(all.map((d) => d.id));
    for (const d of all) {
      this.store.deleteDevice(d.id);
      this.store.setSetting(pushKey(d.id), undefined);
      this.store.setSetting(waitingKey(d.id), undefined);
      this.dropPending(d.id);
      this.sockets.send(d.id, { t: "revoked" });
    }
    this.pending.clear();
    this.live.clear();
    this.connector.revokeAll();
    this.store.setSetting(GEMINI_CONNECTOR, undefined);
    this.store.setSetting(CONNECTOR_TASKS, undefined);
    this.store.dropQueue();
    this.store.dropAgentEvents();
    this.agentRing.dropAgentEvents();
    this.sockets.closeAll(4001, "revoked");
    this.audit("kill-all");
  }

  /** Deletes all kept agent activity now (the hub page's "delete agent activity"). */
  dropAgentActivity(): void {
    this.agentRing.dropAgentEvents();
    // Rows an older hub wrote, if any are left.
    this.store.dropAgentEvents();
    this.audit("agents-dropped");
  }

  /**
   * A viewer catches up after a reconnect (like SSE's `Last-Event-ID`): the activity batches kept for it after `since`.
   *
   * @param bearer - The viewer's device token.
   * @param since - The last order number it has (0 for all).
   * @returns The envelopes (with `seq` and `at`) and the newest number, or an error.
   */
  async agentsSince(bearer: string | undefined, since: unknown): Promise<{ envs: SealedEnvelope[]; seq: number; more: boolean } | HubError> {
    const d = await this.deviceForToken(bearer);
    if (!d) return fail(401, "Unknown device.");
    if (!this.limits.take(`agents:${d.id}`, LIMITS.ticket)) return fail(429, "Too many tries.");
    const from = typeof since === "string" && /^\d{1,15}$/.test(since) ? Number(since) : 0;
    const rows = this.agentRing.agentEvents(d.id, from, 500);
    const envs = rows.map((r) => ({ ...(JSON.parse(r.env) as SealedEnvelope), seq: r.seq, at: r.createdAt }));
    return { envs, seq: rows.at(-1)?.seq ?? from, more: rows.length === 500 };
  }

  /** Deletes every queued (sealed) message now ("what the hub holds" > delete all). */
  dropQueued(): void {
    this.store.dropQueue();
    for (const d of this.store.devices()) this.dropPending(d.id);
    this.audit("queue-dropped");
  }

  // ---- presence ----

  /** Every device as the others see it (PCs that opted out of appearing are left out). */
  presence(): HubPresence[] {
    return this.store
      .devices()
      .map((d) => this.withLive(d))
      .filter((d) => Hub.reachable(d) && (d.kind === "phone" || d.optIn.appear))
      .map((d) => ({
        id: d.id,
        name: d.name,
        kind: d.kind,
        publicKey: d.publicKey,
        online: this.sockets.isOnline(d.id) || (d.kind === "companion" && !!d.lastSeen && this.now() - d.lastSeen < COMPANION_ONLINE_MS),
        ...(d.lastSeen ? { lastSeen: new Date(d.lastSeen).toISOString() } : {}),
        busy: d.busy,
        optIn: d.optIn,
        agents: d.agents,
        ...(d.version ? { version: d.version } : {}),
        ...this.awayOf(d),
        ...(d.kind === "pc" && d.down ? { down: d.down } : {}),
        ...(d.kind === "pc" && this.directs.has(d.id) ? { direct: this.directs.get(d.id) } : {}),
      }));
  }

  /** "Went to sleep" for a device that is not on the link now (a stale mark is never shown for one that is back). */
  private awayOf(d: DeviceRow): Pick<HubPresence, "away"> {
    return d.away && !this.sockets.isOnline(d.id) ? { away: { at: new Date(d.away.at).toISOString(), note: d.away.note } } : {};
  }

  private broadcastPresence(): void {
    const presence = this.presence();
    for (const d of this.store.devices()) this.sockets.send(d.id, { t: "presence", presence });
  }

  /**
   * The owner page's view: presence, switches, and what the hub holds (counts, no content).
   *
   * @returns The state.
   */
  async state(): Promise<{ devices: Array<HubPresence & { fingerprint: string }>; paused: boolean; cloudOff: boolean; cloudReady: boolean; queued: number; agents: { kept: number; writtenToday: number; freeWrites: number }; connections: ReturnType<ConnectorAuth["list"]>; audit: AuditRow[] }> {
    const all = this.store.devices().filter(Hub.reachable).map((d) => this.withLive(d));
    const devices = await Promise.all(
      all.map(async (d) => ({ id: d.id, name: d.name, kind: d.kind, publicKey: d.publicKey, online: this.sockets.isOnline(d.id), ...(d.lastSeen ? { lastSeen: new Date(d.lastSeen).toISOString() } : {}), busy: d.busy, optIn: d.optIn, agents: d.agents, ...(d.version ? { version: d.version } : {}), ...this.awayOf(d), ...(d.kind === "pc" && d.down ? { down: d.down } : {}), fingerprint: await keyFingerprint(d.publicKey) })),
    );
    // Live activity is kept in memory now and writes no rows: written today is 0 (the field stays for older pages).
    const agents = { kept: this.agentRing.agentEventCount(), writtenToday: 0, freeWrites: FREE_ROWS_PER_DAY };
    const t = this.now();
    const snapshots = all.reduce((n, d) => n + this.pendingFor(d.id).filter((q) => q.expiresAt > t).length, 0);
    return { devices, paused: this.paused, cloudOff: this.store.getSetting("cloudOff") === "1", cloudReady: !!(await this.cloudTrigger()), queued: this.store.queueCount() + snapshots, agents, connections: this.connector.list(), audit: this.store.auditList(100) };
  }

  // ---- sockets ----

  /**
   * A device's socket opened: welcome it, then hand it what waited for it (oldest first).
   *
   * @param deviceId - The device (from its ticket).
   */
  async onOpen(deviceId: string): Promise<void> {
    const d = this.store.device(deviceId);
    if (!d) return this.sockets.close(deviceId, 4001, "revoked");
    const t = this.now();
    this.live.set(deviceId, { busy: d.busy, agents: d.agents, lastSeen: t });
    // Last seen is kept in memory while it is on (written when it leaves, and at most every 15 minutes).
    if (!d.lastSeen || t - d.lastSeen > WRITE_PACE.lastSeenMs) this.saveDeviceSoft({ ...d, lastSeen: t });
    this.sockets.send(deviceId, { t: "welcome", deviceId, hubKey: (await this.ownKey())?.publicKey ?? "", presence: this.presence(), paused: this.paused, rotateDue: t - d.tokenIssuedAt > HUB_TIMES.rotateAfter });
    // Queued messages and waiting snapshots, oldest first (what storage refuses to read now comes on the next connect).
    let queued: QueuedRow[] = [];
    if (Hub.reachable(d)) {
      try {
        queued = this.store.queued(deviceId);
      } catch (e) {
        if (!storageCode(e)) throw e;
        this.deps.warn?.("queued messages could not be read (storage refused)");
      }
    }
    const waiting = [...queued, ...(Hub.reachable(d) ? this.pendingFor(deviceId) : [])].sort((a, b) => a.createdAt - b.createdAt);
    for (const q of waiting) {
      if (q.expiresAt <= t) continue;
      this.sockets.send(deviceId, { t: "deliver", env: JSON.parse(q.env) as SealedEnvelope });
    }
    if (t - (this.connectAudited.get(deviceId) ?? -Infinity) > HUB_TIMES.connectAudit) {
      this.connectAudited.set(deviceId, t);
      this.audit("connect", { deviceId });
    }
    this.broadcastPresence();
  }

  /**
   * A device's socket closed: remember when it was last seen and tell the others.
   *
   * @param deviceId - The device.
   */
  onClose(deviceId: string): void {
    const d = this.store.device(deviceId);
    // The heartbeat state from memory is written once now, so the owner sees what was running when it left.
    if (d && Hub.reachable(d)) this.saveDeviceSoft({ ...this.withLive(d), lastSeen: this.now(), busy: false });
    this.live.delete(deviceId);
    this.broadcastPresence();
  }

  /**
   * One frame from a device's socket.
   *
   * @param deviceId - The sender (from its ticket, never from the frame).
   * @param raw - The text received.
   */
  async onFrame(deviceId: string, raw: unknown): Promise<void> {
    const refuse = (code: HubRefusal, id?: string) => void this.sockets.send(deviceId, { t: "refused", code, ...(id ? { id } : {}) });
    const d = this.store.device(deviceId);
    if (!d) return this.sockets.close(deviceId, 4001, "revoked");
    const f = parseDeviceFrame(raw);
    // A PC's answer to a connector question the hub is waiting for is not counted with its other frames (18.12: a PC
    // that reported live activity used up its frames, its answer was refused "rate-limited" and dropped, and the call
    // ended "did not answer within 8 s" though the PC had done it). These frames have a count of their own (a frame says
    // its kind before it is opened, so a PC with one question pending could otherwise send without end).
    const answer = f?.t === "send" && f.env.to === "hub" && f.env.kind === "connector_answer" && [...this.asks.values()].some((a) => a.pc === deviceId);
    if (!(answer && this.limits.take(`connectorAnswer:${deviceId}`, LIMITS.connectorAnswer)) && !this.limits.take(`message:${deviceId}`, LIMITS.message)) return refuse("rate-limited");
    if (this.paused) return refuse("paused");
    // An unknown or malformed frame is refused alone: the device stays connected and online (an older or newer
    // KesherAI may send fields or frames this hub does not know).
    if (!f) return refuse("bad-frame");
    const t = this.now();
    switch (f.t) {
      case "hello":
      case "beat": {
        const prev = this.withLive(d);
        const { away: _wasAway, ...rest } = prev;
        const next: DeviceRow = { ...rest, busy: f.busy, agents: f.agents, ...(f.t === "hello" || f.optIn ? { optIn: f.optIn ?? d.optIn } : {}), ...(f.t === "hello" && f.version ? { version: f.version } : {}) };
        // A hello carries the PC's last downtime and its quiet hours (for the "PC offline" note); a missing quiet hint
        // means "off now", a missing downtime means an older PC (the old record stays).
        if (f.t === "hello" && next.kind === "pc") {
          delete next.quiet;
          if (f.quiet) next.quiet = f.quiet;
          if (f.down) next.down = f.down;
        }
        // A phone's opt-in has no meaning (it is not a worker); the Claude chat only reports activity, nothing else.
        if (next.kind === "phone") next.optIn = { ...DEFAULT_OPT_IN };
        if (next.kind === "claude-chat") Object.assign(next, { optIn: CLAUDE_CHAT_OPT_IN, agents: [] });
        if (!next.optIn.reportLinks) next.agents = next.agents.map(({ link: _link, ...a }) => a);
        // Busy and agents change with every agent step: kept in memory and broadcast. What must survive (opt-in,
        // version, the away mark) is written when it changes; last seen at most every 15 minutes (rows written count).
        const changedLive = JSON.stringify([prev.busy, prev.agents]) !== JSON.stringify([next.busy, next.agents]);
        const changedSaved = JSON.stringify([d.optIn, d.version, d.away, d.down, d.quiet]) !== JSON.stringify([next.optIn, next.version, next.away, next.down, next.quiet]);
        this.live.set(deviceId, { busy: next.busy, agents: next.agents, lastSeen: t });
        let changedDirect = false;
        if (f.t === "hello") {
          const before = JSON.stringify(this.directs.get(deviceId) ?? null);
          if (f.direct && next.kind === "pc") this.directs.set(deviceId, f.direct);
          else this.directs.delete(deviceId);
          changedDirect = before !== JSON.stringify(this.directs.get(deviceId) ?? null);
        }
        if (Hub.reachable(d) && (changedSaved || !d.lastSeen || t - d.lastSeen > WRITE_PACE.lastSeenMs)) this.saveDeviceSoft({ ...next, lastSeen: t });
        else if (changedSaved) this.store.remember(next);
        if (changedLive || changedSaved || changedDirect) this.broadcastPresence();
        return;
      }
      case "away": {
        // "Going to sleep / shutting down" (or "back"): shown to the owner's other devices instead of a plain "offline".
        const { away: _prev, ...rest } = this.withLive(d);
        this.saveDeviceSoft({ ...rest, lastSeen: t, ...(f.state === "asleep" ? { away: { at: t, note: f.note } } : {}) });
        return this.broadcastPresence();
      }
      case "ack":
        if (!this.ackLive(deviceId, f.id)) this.store.dequeue(deviceId, f.id);
        return;
      case "send":
        return this.relay(d, f.env, refuse);
      case "agents":
        return this.agentActivity(d, f.envs, refuse);
      case "ping":
        // On Cloudflare the hub's auto-response answers pings without waking; this is the local (test) path.
        this.live.set(deviceId, { busy: this.withLive(d).busy, agents: this.withLive(d).agents, lastSeen: t });
        if (Hub.reachable(d) && (!d.lastSeen || t - d.lastSeen > WRITE_PACE.lastSeenMs)) this.saveDeviceSoft({ ...d, lastSeen: t });
        return void this.sockets.send(deviceId, { t: "pong" });
      case "sync":
        return this.syncPing(d);
    }
  }

  /**
   * A device wrote to the owner's Google Drive: tell the other devices to pull now. The hub only passes the bare
   * ping on (it never sees Drive data); the Claude chat has no Drive and gets none. Pings faster than one per
   * {@link HUB_LIMITS.syncPingMs} are dropped without an answer (a `refused` would slow the sender's live activity,
   * and the timers pull anyway).
   */
  private syncPing(from: DeviceRow): void {
    if (from.kind === "claude-chat" || !this.limits.take(`sync:${from.id}`, LIMITS.syncPing)) return;
    for (const d of this.store.devices()) if (d.id !== from.id && d.kind !== "claude-chat" && Hub.reachable(d)) this.sockets.send(d.id, { t: "sync" });
  }

  /**
   * Live agent activity from a PC: each batch (sealed to one phone) is kept in its run's short ring in memory (never
   * written: see {@link WRITE_PACE}) and delivered at once to that phone's open sockets; nothing is queued or acked
   * (the next batch carries the whole state again).
   */
  private agentActivity(from: DeviceRow, envs: SealedEnvelope[], refuse: (code: HubRefusal, id?: string) => void): void {
    // A PC that opted in, or the Claude chat (its whole job is this; it never takes tasks).
    if (!(from.kind === "pc" && from.optIn.reportActivity) && from.kind !== "claude-chat") return refuse("not-allowed");
    const t = this.now();
    for (const env of envs) {
      if (env.from !== from.id || !env.run) return refuse("not-allowed", env.id);
      const to = this.store.device(env.to);
      if (!to || to.kind !== "phone" || !Hub.reachable(to)) continue;
      const row = this.agentRing.addAgentEvent({ to: to.id, from: from.id, run: env.run, n: env.n ?? 0, env: JSON.stringify(env), createdAt: t }, HUB_LIMITS.agentEventsPerRun);
      // The whole ring is capped too (scan 168), oldest rows first.
      this.agentRing.capAgentEvents(HUB_LIMITS.agentEventsTotal);
      this.sockets.send(to.id, { t: "deliver", env: { ...env, seq: row.seq, at: t } });
    }
  }

  /** Routes one sealed envelope: to the hub's cloud path, or queued for a device and delivered when it is on. */
  private async relay(from: DeviceRow, env: SealedEnvelope, refuse: (code: HubRefusal, id?: string) => void): Promise<void> {
    if (env.from !== from.id) return refuse("not-allowed", env.id);
    if (env.kind === "task" || env.kind === "cloud") {
      if (!this.limits.take(`task:${from.id}`, LIMITS.task)) return refuse("rate-limited", env.id);
    }
    // A PC answers a task the Claude connector sent (sealed from the hub) with progress and a result sealed to the hub.
    // The hub does not open them (no plain result is ever kept here): taken and dropped; the owner reads the result on
    // the PC's board or the hub page.
    if (env.to === "hub" && (env.kind === "progress" || env.kind === "result")) return void this.sockets.send(from.id, { t: "sent", id: env.id, queued: false });
    // A PC's answer to the connector's question: opened in memory for the waiting MCP call, never queued or kept.
    if (env.to === "hub" && env.kind === "connector_answer") return this.connectorAnswer(from, env, refuse);
    // The Gemini connector's PC shares its research agents' outbox (research-agents.ts): opened and kept by the hub.
    if (env.to === "hub" && env.kind === "research_outbox") return this.researchOutbox(from, env, refuse);
    if (env.to === "hub") return this.cloud(from, env, refuse);
    // An ask note only rides inside an `approvals` envelope (into the Web Push payload), never on its own. Only the hub
    // asks the connector's questions, and their answers go to the hub only.
    if (env.kind === "cloud" || env.kind === "cloud_started" || env.kind === "ask_note" || env.kind === "connector_query" || env.kind === "connector_answer" || env.kind === "research_outbox" || env.kind === "research_lease") return refuse("not-allowed", env.id);
    const to = this.store.device(env.to);
    if (!to || to.id === from.id || !Hub.reachable(to)) return refuse("no-recipient", env.id);
    // The Claude chat only reports activity (`agents` frames): it neither sends nor gets relayed messages.
    if (from.kind === "claude-chat" || to.kind === "claude-chat") return refuse("not-allowed", env.id);
    // The Companion channel (companion-remote.ts): a command from a paired phone or hub page to the Companion only, its
    // result back the other way. A few small, short-lived entries at most wait for a Companion that is off.
    if (env.kind === "companion_cmd" || env.kind === "companion_result") {
      const cmd = env.kind === "companion_cmd";
      if (cmd ? from.kind !== "phone" || to.kind !== "companion" : from.kind !== "companion" || to.kind !== "phone") return refuse("not-allowed", env.id);
      if (!this.limits.take(`command:${from.id}`, LIMITS.command)) return refuse("rate-limited", env.id);
      if (cmd && this.store.queued(to.id).filter((q) => q.kind === "companion_cmd").length >= COMPANION_QUEUE_MAX) return refuse("rate-limited", env.id);
    } else if (from.kind === "companion" || to.kind === "companion") return refuse("not-allowed", env.id);
    if (env.kind === "task" && (to.kind !== "pc" || !to.optIn.appear || !to.optIn.acceptTasks)) return refuse("not-accepting", env.id);
    // A task-inbox report, the approvals waiting on a PC, its shared task board and its providers' quotas go from a PC to the owner's phones (and the hub page) only.
    if ((env.kind === "inbox_task" || env.kind === "approvals" || env.kind === "approval_request" || env.kind === "board" || env.kind === "quotas" || env.kind === "claude_work") && (from.kind !== "pc" || to.kind !== "phone")) return refuse("not-allowed", env.id);
    // An approval answer or a command (Run, Cancel) goes from a paired phone (or the hub page) to a PC only, at a human pace.
    if ((env.kind === "command_result" || env.kind === "taskchat_answer" || env.kind === "taskchat_partial") && (from.kind !== "pc" || to.kind !== "phone")) return refuse("not-allowed", env.id);
    // The task chat (sealed, the hub never reads it): from a paired phone or the hub page to a PC, at a human pace.
    if (env.kind === "approval_answer" || env.kind === "command" || env.kind === "taskchat") {
      if (from.kind !== "phone" || to.kind !== "pc") return refuse("not-allowed", env.id);
      if (!this.limits.take(`command:${from.id}`, LIMITS.command)) return refuse("rate-limited", env.id);
    }
    const t = this.now();
    // The note is for the push only: the queued and delivered envelope goes without it.
    const { note, ...plain } = env;
    if (LIVE_KINDS.has(env.kind)) return this.relayLive(from, to, env, plain, note);
    let added: boolean;
    try {
      added = this.store.enqueue({ id: env.id, to: to.id, from: from.id, kind: env.kind, expiresAt: t + env.ttl * 1000, env: JSON.stringify(plain), createdAt: t });
    } catch (e) {
      if (!storageCode(e)) throw e;
      // Storage refused: a recipient that is on still gets it now (not kept, so no redelivery); one that is off cannot.
      if (!this.sockets.send(to.id, { t: "deliver", env: plain })) return refuse("storage-limit", env.id);
      return void this.sockets.send(from.id, { t: "sent", id: env.id, queued: false });
    }
    if (!added) return void this.sockets.send(from.id, { t: "sent", id: env.id, queued: true });
    const online = this.sockets.send(to.id, { t: "deliver", env: plain });
    this.sockets.send(from.id, { t: "sent", id: env.id, queued: !online });
    this.audit(`relay-${env.kind}`, { deviceId: from.id });
  }

  /**
   * Routes a snapshot kind ({@link LIVE_KINDS}) without the queue table: delivered now when the recipient is on, and
   * kept in memory until its ack (a progress note is not kept at all). Kinds a phone needs after the hub sleeps are
   * saved, paced, by {@link markPending}. Never audited (they come often and say nothing new).
   */
  private async relayLive(from: DeviceRow, to: DeviceRow, env: SealedEnvelope, plain: SealedEnvelope, note: SealedEnvelope["note"]): Promise<void> {
    const t = this.now();
    if (!UNKEPT_KINDS.has(env.kind)) {
      const list = this.pendingFor(to.id);
      if (list.some((q) => q.id === env.id)) return void this.sockets.send(from.id, { t: "sent", id: env.id, queued: true });
      const keep = list.filter((q) => q.expiresAt > t && !(REPLACING_KINDS.has(env.kind) && q.kind === env.kind && q.from === from.id));
      keep.push({ id: env.id, to: to.id, from: from.id, kind: env.kind, expiresAt: t + env.ttl * 1000, env: JSON.stringify(plain), createdAt: t });
      this.pending.set(to.id, Hub.capPending(keep));
      if (SAVED_KINDS.has(env.kind) || list.some((q) => SAVED_KINDS.has(q.kind)) !== keep.some((q) => SAVED_KINDS.has(q.kind))) this.markPending(to.id);
    }
    const online = this.sockets.send(to.id, { t: "deliver", env: plain });
    this.sockets.send(from.id, { t: "sent", id: env.id, queued: !online });
    if (env.kind === "approvals" && env.waiting !== undefined) {
      this.bestEffort(() => this.noteWaiting(from.id, env.waiting!));
      // A push needs its subscription read and its count written: skipped (noted) when storage refuses.
      await this.notifyWaiting(to.id, env.waiting, online, note).catch((e: unknown) => {
        if (!storageCode(e)) throw e;
        this.deps.warn?.("a notification was skipped (storage refused)");
      });
    }
  }

  /** The newest snapshots that fit one device's caps (count and characters). */
  private static capPending(list: QueuedRow[]): QueuedRow[] {
    let chars = 0;
    const out: QueuedRow[] = [];
    for (const q of [...list].reverse()) {
      chars += q.env.length;
      if (out.length >= WRITE_PACE.snapshotsPerDevice || chars > WRITE_PACE.snapshotChars) break;
      out.push(q);
    }
    return out.reverse();
  }

  /** One device's waiting snapshots (read from its saved row the first time after the hub wakes). */
  private pendingFor(deviceId: string): QueuedRow[] {
    let list = this.pending.get(deviceId);
    if (!list) {
      let raw: string | undefined;
      try {
        raw = this.store.getSetting(pendingKey(deviceId));
        this.savedText.set(deviceId, raw);
      } catch (e) {
        if (!storageCode(e)) throw e;
        // Storage refused: start from memory (the PC's next snapshots replace what was saved); the next save overwrites.
        this.savedText.set(deviceId, "\u0000unread");
      }
      list = [];
      try {
        const x = JSON.parse(raw ?? "[]") as unknown;
        if (Array.isArray(x)) list = (x as QueuedRow[]).filter((q) => q && typeof q.id === "string" && typeof q.env === "string" && typeof q.kind === "string" && Number.isFinite(q.expiresAt));
      } catch {
        // A damaged row reads as empty (the PC sends the next snapshot anyway).
      }
      this.pending.set(deviceId, list);
    }
    return list;
  }

  /**
   * An ack for a waiting snapshot: it leaves memory (and, paced, the saved row).
   *
   * @returns Whether the id was a snapshot (otherwise it is a queued message).
   */
  private ackLive(deviceId: string, id: string): boolean {
    const list = this.pendingFor(deviceId);
    const hit = list.find((q) => q.id === id);
    if (!hit) return false;
    this.pending.set(deviceId, list.filter((q) => q !== hit));
    if (SAVED_KINDS.has(hit.kind)) this.markPending(deviceId);
    return true;
  }

  /**
   * Saves a device's waiting snapshots soon: not before {@link WRITE_PACE.snapshotDelayMs} (a phone that is on acks
   * first, and then nothing changed) and at most once per {@link WRITE_PACE.snapshotMs}.
   */
  private markPending(deviceId: string): void {
    if (this.saveDue.has(deviceId)) return;
    this.saveDue.add(deviceId);
    const wait = Math.max(WRITE_PACE.snapshotDelayMs, (this.savedAt.get(deviceId) ?? -Infinity) + WRITE_PACE.snapshotMs - this.now());
    this.schedule(() => {
      this.saveDue.delete(deviceId);
      this.savePending(deviceId);
    }, wait);
  }

  /** Writes a device's saved snapshots now, when they differ from what is saved. */
  private savePending(deviceId: string): void {
    let known: DeviceRow | undefined;
    try {
      known = this.store.device(deviceId);
    } catch (e) {
      if (!storageCode(e)) throw e;
      return this.deps.warn?.("waiting snapshots were not saved (storage refused)");
    }
    if (!known) return;
    const t = this.now();
    const keep = this.pendingFor(deviceId).filter((q) => SAVED_KINDS.has(q.kind) && q.expiresAt > t);
    const text = keep.length ? JSON.stringify(keep) : undefined;
    if (text === this.savedText.get(deviceId)) return;
    this.savedAt.set(deviceId, t);
    this.bestEffort(() => {
      this.store.setSetting(pendingKey(deviceId), text);
      this.savedText.set(deviceId, text);
    });
  }

  /** Forgets a device's waiting snapshots (memory and saved row). */
  private dropPending(deviceId: string): void {
    this.pending.delete(deviceId);
    this.savedText.delete(deviceId);
    this.bestEffort(() => this.store.setSetting(pendingKey(deviceId), undefined));
  }

  /**
   * One approval answer from a phone's service worker (the notification's Approve / Deny or Run / Not now, with the
   * hub page closed and so no socket): the same checks and relay as a socket `send`, for this one kind only. The
   * envelope is sealed and signed by the device itself (the hub cannot read or forge it); the PC checks the device.
   *
   * @param bearer - The device's token.
   * @param body - `{env}`: the sealed `approval_answer`.
   * @returns Whether it was queued for a PC that is off, or why it was refused.
   */
  async answerByHttp(bearer: string | undefined, body: unknown): Promise<{ ok: true; queued: boolean } | HubError> {
    const d = await this.deviceForToken(bearer);
    if (!d) return fail(401, "Unknown device.");
    if (d.kind !== "phone") return fail(403, "Only a phone or a hub page answers approvals.");
    if (this.paused) return fail(503, "The hub is paused.");
    if (!this.limits.take(`message:${d.id}`, LIMITS.message)) return fail(429, "rate-limited");
    const env = parseEnvelope(body && typeof body === "object" ? (body as { env?: unknown }).env : undefined);
    if (!env || env.kind !== "approval_answer" || env.from !== d.id) return fail(400, "bad-frame");
    let refused: HubRefusal | undefined;
    await this.relay(d, env, (code) => void (refused = code));
    // The PC is off and storage refuses to queue the answer: the same 503 as other refused writes.
    if (refused === "storage-limit") throw new HubStorageError("hub-storage-limit", new Error("the answer could not be queued"));
    if (refused) return fail(refused === "rate-limited" ? 429 : refused === "no-recipient" ? 404 : 403, refused);
    return { ok: true, queued: !this.sockets.isOnline(env.to) };
  }

  /**
   * The phone app's board page (read only): the PC boards (`board` snapshots) the hub keeps for this phone, still sealed
   * to it, with the PCs' public keys to open them. The hub does not open, change or ack them (a snapshot leaves only
   * by the phone's own ack on the socket), so the hub page and this page see the same ones.
   *
   * @param bearer - The device's token.
   * @returns The sealed `board` envelopes and the PCs (id, name, public key), or why it was refused.
   */
  async boardByHttp(bearer: string | undefined): Promise<{ envs: SealedEnvelope[]; pcs: Array<{ id: string; name: string; publicKey: string }> } | HubError> {
    const d = await this.deviceForToken(bearer);
    if (!d) return fail(401, "Unknown device.");
    if (d.kind !== "phone") return fail(403, "Only a phone or a hub page reads the board.");
    if (this.paused) return fail(503, "The hub is paused.");
    if (!this.limits.take(`message:${d.id}`, LIMITS.message)) return fail(429, "rate-limited");
    const t = this.now();
    const envs: SealedEnvelope[] = [];
    for (const q of this.pendingFor(d.id)) {
      if (q.kind !== "board" || q.expiresAt <= t) continue;
      const env = parseEnvelope(JSON.parse(q.env));
      if (env) envs.push(env);
    }
    const pcs = this.store.devices().filter((x) => x.kind === "pc").map((x) => ({ id: x.id, name: x.name, publicKey: x.publicKey }));
    return { envs, pcs };
  }

  // ---- the Companion's poll ----

  /**
   * One poll from the Kesher Companion (a separate tiny program that polls over HTTPS and opens no port): it hands in
   * the ids it has handled (`ack`, removed from the queue) and its sealed results (`out`, relayed like a socket
   * `send`), and gets the sealed commands waiting for it, the paired phones' keys (to check who sent a command) and
   * whether its token is due to rotate. Everything is sealed device to device; the hub reads nothing.
   *
   * @param bearer - The Companion's device token.
   * @param body - `{ack?: string[], out?: SealedEnvelope[]}`.
   * @returns The waiting commands and phones, or an error.
   */
  async companionPoll(bearer: string | undefined, body: unknown): Promise<{ envs: SealedEnvelope[]; phones: Array<{ id: string; publicKey: string }>; rotateDue: boolean } | HubError> {
    const d = await this.deviceForToken(bearer);
    if (!d || d.kind !== "companion") return fail(401, "Unknown device.");
    if (this.paused) return fail(503, "The hub is paused.");
    if (!this.limits.take(`companionPoll:${d.id}`, LIMITS.companionPoll)) return fail(429, "rate-limited");
    const b = body && typeof body === "object" ? (body as { ack?: unknown; out?: unknown }) : {};
    const t = this.now();
    this.live.set(d.id, { busy: false, agents: [], lastSeen: t });
    if (!d.lastSeen || t - d.lastSeen > WRITE_PACE.lastSeenMs) this.saveDeviceSoft({ ...d, lastSeen: t });
    for (const id of Array.isArray(b.ack) ? b.ack.slice(0, 10) : []) if (isHubId(id)) this.store.dequeue(d.id, id);
    for (const raw of Array.isArray(b.out) ? b.out.slice(0, 3) : []) {
      const env = parseEnvelope(raw);
      if (env && env.kind === "companion_result" && env.from === d.id) await this.relay(d, env, () => undefined);
    }
    const envs = this.store.queued(d.id).filter((q) => q.kind === "companion_cmd" && q.expiresAt > t).slice(0, COMPANION_QUEUE_MAX).map((q) => JSON.parse(q.env) as SealedEnvelope);
    const phones = this.store.devices().filter((x) => x.kind === "phone" && Hub.reachable(x)).slice(0, 8).map((x) => ({ id: x.id, publicKey: x.publicKey }));
    return { envs, phones, rotateDue: t - d.tokenIssuedAt > HUB_TIMES.rotateAfter };
  }

  // ---- Web Push ("N waiting for you" on a phone whose page is closed) ----

  /**
   * Keeps a browser's push subscription for the paired device that sends it (one per device; a new one replaces it).
   *
   * @param bearer - The device's token.
   * @param body - `{endpoint, keys: {p256dh, auth}, lang}` from the page.
   * @returns ok, or an error.
   */
  async pushSubscribe(bearer: string | undefined, body: unknown): Promise<{ ok: true } | HubError> {
    const d = await this.deviceForToken(bearer);
    if (!d) return fail(401, "Unknown device.");
    if (d.kind !== "phone") return fail(403, "Only a phone or a hub page gets notifications.");
    if (!this.deps.config.vapid) return fail(503, "Notifications are not set up on this hub.");
    const sub = cleanPushSub(body);
    if (!sub) return fail(400, "That is not a push subscription this hub can use.");
    const row: StoredPushSub = { ...sub, count: 0, last: 0 };
    this.store.setSetting(pushKey(d.id), JSON.stringify(row));
    this.audit("push-on", { deviceId: d.id });
    return { ok: true };
  }

  /**
   * Forgets the device's push subscription ("Stop notifying this device").
   *
   * @param bearer - The device's token.
   * @returns ok, or an error.
   */
  async pushUnsubscribe(bearer: string | undefined): Promise<{ ok: true } | HubError> {
    const d = await this.deviceForToken(bearer);
    if (!d) return fail(401, "Unknown device.");
    this.store.setSetting(pushKey(d.id), undefined);
    this.audit("push-off", { deviceId: d.id });
    return { ok: true };
  }

  /** The device's push subscription, if any. */
  private pushSub(deviceId: string): StoredPushSub | undefined {
    const raw = this.store.getSetting(pushKey(deviceId));
    if (!raw) return undefined;
    try {
      return JSON.parse(raw) as StoredPushSub;
    } catch {
      return undefined;
    }
  }

  /**
   * A PC's waiting count reached a phone. With the page open (online) it only notes what the phone saw. Closed, and
   * the count grew past what it last saw or was told: one push, at most one per {@link PUSH.gapMs} (sooner ones
   * collapse into the notification already shown). A subscription the push service calls gone (404, 410) is dropped.
   */
  private async notifyWaiting(deviceId: string, n: number, online: boolean, note?: SealedEnvelope): Promise<void> {
    const sub = this.pushSub(deviceId);
    const vapid = this.deps.config.vapid;
    if (!sub || !vapid) return;
    const t = this.now();
    const save = (row: StoredPushSub) => this.store.setSetting(pushKey(deviceId), JSON.stringify(row));
    if (online || n <= sub.count) {
      if (n !== sub.count) save({ ...sub, count: n });
      return;
    }
    if (t - sub.last < PUSH.gapMs) return;
    save({ ...sub, count: n, last: t });
    try {
      const status = await sendPush(sub, n, vapid, { fetch: this.deps.fetchPush ?? fetch.bind(globalThis), now: t }, note);
      if (status === 404 || status === 410) {
        this.store.setSetting(pushKey(deviceId), undefined);
        this.audit("push-gone", { deviceId });
      } else if (status >= 400) this.audit("push-failed", { deviceId });
    } catch {
      this.audit("push-failed", { deviceId });
    }
  }

  /** The Claude path: open the one message sealed to the hub, fire the scheduled task, answer sealed to the sender. */
  private async cloud(from: DeviceRow, env: SealedEnvelope, refuse: (code: HubRefusal, id?: string) => void): Promise<void> {
    if (env.kind !== "cloud") return refuse("not-allowed", env.id);
    const trigger = await this.cloudTrigger();
    const key = await this.ownKey();
    if (!trigger || !key) return refuse("cloud-off", env.id);
    let body;
    try {
      body = await openEnvelope(env, key.privateKey, from.publicKey);
    } catch {
      return refuse("bad-frame", env.id);
    }
    if (body.type !== "task") return refuse("bad-frame", env.id);
    // Plain text exists only here, in memory, for this one call; nothing of it is stored or logged.
    const r = await this.deps.fireClaude(fireText(body.title, body.spec), trigger);
    this.audit(r.ok ? "cloud-fired" : "cloud-failed", { deviceId: from.id });
    const reply = await sealMessage({ from: "hub", to: from.id, kind: "cloud_started" }, { type: "cloud_started", taskId: body.taskId, ...(r.ok ? (r.sessionUrl ? { sessionUrl: r.sessionUrl } : {}) : { error: r.error }) }, key.privateKey, from.publicKey);
    const t = this.now();
    this.store.enqueue({ id: reply.id, to: from.id, from: "hub", kind: reply.kind, expiresAt: t + reply.ttl * 1000, env: JSON.stringify(reply), createdAt: t });
    this.sockets.send(from.id, { t: "sent", id: env.id, queued: false });
    this.sockets.send(from.id, { t: "deliver", env: reply });
  }

  // ---- the Claude connector's view (mcp.ts): metadata the hub already holds, and tasks sealed by the hub ----

  /** Keeps a PC's latest waiting count (written only when it changes; the PC sends the same number to each phone). */
  private noteWaiting(pcId: string, n: number): void {
    const count = Math.max(0, Math.floor(n));
    let old: number | undefined;
    try {
      old = (JSON.parse(this.store.getSetting(waitingKey(pcId)) ?? "null") as { n?: number } | null)?.n;
    } catch {
      // A damaged value is replaced below.
    }
    if (old !== count) this.store.setSetting(waitingKey(pcId), JSON.stringify({ n: count, at: this.now() }));
  }

  /**
   * Each PC's last "waiting for you" count, as it told the owner's phones (in clear, for Web Push). What waits is
   * sealed to the phones; the hub has the number only.
   *
   * @returns One entry per PC that has reported a count.
   */
  waitingCounts(): Array<{ deviceId: string; name: string; waiting: number; at: number }> {
    return this.store.devices().flatMap((d) => {
      const raw = d.kind === "pc" ? this.store.getSetting(waitingKey(d.id)) : undefined;
      if (!raw) return [];
      try {
        const w = JSON.parse(raw) as { n: number; at: number };
        return [{ deviceId: d.id, name: d.name, waiting: w.n, at: w.at }];
      } catch {
        return [];
      }
    });
  }

  /**
   * What the hub can tell about tasks without opening anything: sealed task messages still waiting for each PC, and
   * the tasks the connector sent (ids, target, time; whether the PC took them yet).
   *
   * @returns Queued counts per PC and the connector's own recent tasks.
   */
  connectorTasks(): { queued: Array<{ deviceId: string; name: string; tasks: number; other: number }>; sent: Array<ConnectorTaskRow & { name: string; taken: boolean }> } {
    const t = this.now();
    const devs = this.store.devices();
    const queued = devs
      .filter((d) => d.kind === "pc")
      .map((d) => {
        const q = this.store.queued(d.id).filter((x) => x.expiresAt > t);
        return { deviceId: d.id, name: d.name, tasks: q.filter((x) => x.kind === "task").length, other: q.filter((x) => x.kind !== "task").length };
      });
    const sent = this.sentTasks().map((s) => ({ ...s, name: devs.find((d) => d.id === s.to)?.name ?? "?", taken: !this.store.queued(s.to).some((q) => q.id === s.envId) }));
    return { queued, sent };
  }

  private sentTasks(): ConnectorTaskRow[] {
    try {
      const x = JSON.parse(this.store.getSetting(CONNECTOR_TASKS) ?? "[]") as unknown;
      return Array.isArray(x) ? (x as ConnectorTaskRow[]) : [];
    } catch {
      return [];
    }
  }

  /**
   * The connector's `send_task`: the hub seals the task with its own key (the key the Claude cloud path already uses)
   * to one PC that takes this kind of task, queues it and delivers it when the PC is on. The text came from Claude in
   * plain form; it exists here in memory for this call only and is never stored or logged. The PC adds it to its board
   * as "from the cloud hub"; an Antigravity task still waits for Run by hand.
   *
   * @param req - Title, spec, which PC and which executor.
   * @param grantId - The connection that asked (for the rate limit and the log).
   * @returns The task id, the PC and whether it was delivered now, or an error in words.
   */
  async sendConnectorTask(req: ConnectorTaskRequest, grantId: string): Promise<{ taskId: string; deviceId: string; name: string; delivered: boolean } | { error: string }> {
    if (this.paused) return { error: "The hub is paused." };
    const title = req.title.trim().slice(0, HUB_LIMITS.titleChars);
    if (!title) return { error: "A title is needed." };
    if (req.spec.length > HUB_LIMITS.specChars) return { error: `The spec is longer than ${HUB_LIMITS.specChars} characters.` };
    const takes = (d: DeviceRow) => d.kind === "pc" && d.optIn.appear && d.optIn.acceptTasks && (req.executor === "pc-local" ? d.optIn.acceptLocal : d.optIn.acceptAntigravity);
    const pcs = this.store.devices().filter((d) => d.kind === "pc");
    const want = (req.device ?? "").trim();
    const named = want ? pcs.filter((d) => d.id === want || d.name.toLowerCase() === want.toLowerCase()) : pcs.filter(takes);
    if (!named.length) return { error: want ? `No paired PC is called "${want.slice(0, 60)}".` : "No PC takes this kind of task (on the PC: Settings › Kesher Cloud)." };
    if (named.length > 1) return { error: `More than one PC fits; name one: ${named.map((d) => d.name).join(", ")}.` };
    const pc = named[0]!;
    if (!takes(pc)) return { error: `"${pc.name}" does not take ${req.executor === "pc-local" ? "local-model" : "Antigravity"} tasks (on the PC: Settings › Kesher Cloud).` };
    if (!this.limits.take(`task:${grantId}`, LIMITS.task)) return { error: "Too many tasks in an hour." };
    const key = await this.ownKey();
    if (!key) return { error: "The hub has no key yet." };
    const taskId = randomB64url(16);
    const env = await sealMessage({ from: "hub", to: pc.id, kind: "task" }, { type: "task", taskId, title, spec: req.spec, executor: req.executor, ifOffline: "wait", createdAt: new Date(this.now()).toISOString() }, key.privateKey, pc.publicKey);
    const t = this.now();
    this.store.enqueue({ id: env.id, to: pc.id, from: "hub", kind: "task", expiresAt: t + env.ttl * 1000, env: JSON.stringify(env), createdAt: t });
    const delivered = this.sockets.send(pc.id, { t: "deliver", env });
    this.store.setSetting(CONNECTOR_TASKS, JSON.stringify([...this.sentTasks(), { envId: env.id, taskId, to: pc.id, executor: req.executor, at: t }].slice(-20)));
    return { taskId, deviceId: pc.id, name: pc.name, delivered };
  }

  /** The connector's questions waiting for a PC's answer, by query id (memory only; see {@link connectorAsk}). */
  private readonly asks = new Map<string, { pc: string; done: (a: ConnectorAnswer | { error: string }) => void }>();

  /**
   * Asks one PC a question of the Claude connector (hub-connector.ts; Roee's "option A", 27.11) and waits for its
   * answer. The query is sealed with the hub's own key and sent over the PC's open socket only: never queued (an off
   * PC is an error now, not a message kept for later). The PC refuses it unless its "Claude connector may read and
   * run" opt-in is on; the hub checks the same opt-in first only to answer sooner. The answer is opened here, in
   * memory, for this one call; nothing of it is stored or logged.
   *
   * @param query - The question (its `queryId` is made here).
   * @param grantId - The connection that asks (for the rate limit).
   * @param device - A PC's id or name (optional when one PC lets the connector in).
   * @param wait - How long to wait for the answer, in ms.
   * @returns The PC's answer and its name, or an error in words.
   */
  async connectorAsk(query: Record<string, unknown>, grantId: string, device = "", wait: number = CONNECTOR_LIMITS.waitMs): Promise<{ answer: ConnectorAnswer; pc: string } | { error: string; sent?: true }> {
    if (this.paused) return { error: "The hub is paused (hub page › Settings)." };
    const q = parseConnectorQuery({ ...query, queryId: randomB64url(12), at: this.now() });
    if (!q) return { error: "That request is not allowed." };
    const pcs = this.presence().filter((d) => d.kind === "pc");
    const want = device.trim().toLowerCase();
    const named = want ? pcs.filter((d) => d.id.toLowerCase() === want || d.name.toLowerCase() === want) : pcs.filter((d) => d.optIn.connector);
    if (!named.length) return { error: want ? `No paired PC is called "${device.slice(0, 60)}".` : "No PC lets the Claude connector in yet. On the PC: Settings › Kesher Cloud › tick \"Claude connector may read and run\"." };
    const on = named.filter((d) => d.online);
    if (!on.length) return { error: `offline: "${named[0]!.name}" is not online now; try again when it is on.` };
    if (on.length > 1) return { error: `More than one PC fits; name one (device): ${on.map((d) => d.name).join(", ")}.` };
    const pc = on[0]!;
    if (!pc.optIn.connector) return { error: `"${pc.name}" does not let the Claude connector in. On the PC: Settings › Kesher Cloud › tick "Claude connector may read and run".` };
    const quick = q.op === "ask";
    if (!this.limits.take(`${quick ? "connectorQuick" : "connectorAsk"}:${grantId}`, quick ? LIMITS.connectorQuick : LIMITS.connectorAsk)) return { error: "Too many requests in a minute; try again shortly." };
    return this.askPcRetry(pc, q, wait);
  }

  /**
   * The Gemini connector's `kesher_batch_claim` / `kesher_batch_done` (shared gemini-batch-claim.ts): asks the PC the Gemini
   * connector belongs to, the same sealed way as {@link connectorAsk}, and returns its acknowledgement in words. Needs that PC
   * online (the claim is a live handshake: never queued); without it, the copy stays "sent, unconfirmed" on the PC.
   *
   * `batch-get` (gemini-batch-remote.ts) reads one part of a copy the owner made for Gemini, by its copy id
   * (`kesher_batch_get`) or its link id (the `/gb/<id>` link); the hub keeps nothing of it.
   *
   * @param op - "batch-claim", "batch-done" or "batch-get".
   * @param args - The checked arguments (ids, copy, plan; or copy / link and part).
   * @returns The PC's answer text (and for `batch-get` the part's text and place), or an error in words.
   */
  async geminiBatchAsk(op: "batch-claim" | "batch-done" | "batch-get", args: { ids?: string[]; copy?: string; by?: string; plan?: string; link?: string; part?: number }): Promise<{ text: string; pc: string; doc?: string; part?: number; parts?: number } | { error: string }> {
    if (this.paused) return { error: "The hub is paused." };
    const row = this.geminiRow();
    if (!row || !this.store.device(row.deviceId)) return { error: "The Gemini connector is not set up (KesherAI › Settings › Kesher Cloud › Connect Gemini)." };
    const pc = this.presence().find((d) => d.id === row.deviceId);
    if (!pc?.online) return { error: op === "batch-get" ? "offline: KesherAI's PC is not online now, so the copy cannot be read. Try again when it is on." : "offline: KesherAI's PC is not online now, so the claim was not recorded. Write the line \"Taking: <keys>\" and go on." };
    if (!this.limits.take(`batchClaim:${row.deviceId}`, LIMITS.connectorAsk)) return { error: "Too many claim calls in a minute; try again shortly." };
    const q = parseConnectorQuery({ op, ...args, queryId: randomB64url(12), at: this.now() });
    if (!q) return { error: "Those ids are not allowed." };
    this.audit(`mcp-kesher_${op.replace("-", "_")}`, { deviceId: row.deviceId });
    const r = await this.askPcRetry(pc, q, CONNECTOR_LIMITS.waitMs);
    if ("error" in r) return r;
    if (!r.answer.ok) return { error: r.answer.text ?? "The PC refused." };
    const { doc, part, parts } = r.answer;
    return { text: r.answer.text ?? "Received.", pc: r.pc, ...(doc !== undefined ? { doc } : {}), ...(part ? { part } : {}), ...(parts ? { parts } : {}) };
  }

  /**
   * {@link askPc} with one retry (Roee, 08.12: calls failed for minutes with "did not answer"): a try that got no answer, or
   * an answer starting "busy:" (the PC's fast lane gave up on a slow op), is made once more after a short backoff, with a
   * new query id. Only for the ops in CONNECTOR_RETRY_OPS (a repeat changes nothing there); the others (`add`, `action`,
   * `approve`, `job-action`) are tried once, because the first may have been done. The PC going offline between the
   * tries ends it at once with the offline reason.
   */
  private async askPcRetry(pc: { id: string; name: string; publicKey: string }, q: ConnectorQuery, wait: number): Promise<{ answer: ConnectorAnswer; pc: string } | { error: string; timedOut?: true; sent?: true }> {
    const first = await this.askPc(pc, q, wait);
    const slow = "error" in first ? first.timedOut === true : first.answer.ok === false && /^busy:/.test(first.answer.text ?? "");
    if (!slow || !CONNECTOR_RETRY_OPS.includes(q.op)) return first;
    await new Promise((r) => setTimeout(r, Math.min(CONNECTOR_LIMITS.retryBackoffMs, Math.floor(wait / 3))));
    if (!this.presence().find((d) => d.id === pc.id)?.online) return { error: `offline: "${pc.name}" went offline while this call waited; try again when it is on.` };
    const second = await this.askPc(pc, { ...q, queryId: randomB64url(12), at: this.now() }, wait);
    // Both tries failed: the second's reason (it names the wait); a "busy:" answer from the PC is passed on as it is.
    return "error" in second && second.timedOut ? { ...second, error: `${second.error} (tried twice)` } : second;
  }

  /** How long ago a PC last sent anything, in whole seconds (a heartbeat comes about every half minute); undefined if never seen. */
  private silentSeconds(pcId: string): number | undefined {
    const seen = this.presence().find((d) => d.id === pcId)?.lastSeen;
    const at = seen ? Date.parse(seen) : NaN;
    return Number.isFinite(at) ? Math.max(0, Math.round((this.now() - at) / 1000)) : undefined;
  }

  /** Seals one checked query to a PC over its open socket (never queued) and waits for its answer. */
  private async askPc(pc: { id: string; name: string; publicKey: string }, q: ConnectorQuery, wait: number): Promise<{ answer: ConnectorAnswer; pc: string } | { error: string; timedOut?: true; sent?: true }> {
    const key = await this.ownKey();
    if (!key) return { error: "The hub has no key yet." };
    const { queryId, ...rest } = q;
    // Gzipped only when too big for the envelope (a long Hebrew goal): a small query stays plain for an older PC.
    const body = { type: "connector_query" as const, queryId, ...rest };
    const compress = new TextEncoder().encode(JSON.stringify(body)).length > CONNECTOR_LIMITS.sealedBytes;
    const env = await sealMessage({ from: "hub", to: pc.id, kind: "connector_query", ttl: 60, compress }, body, key.privateKey, pc.publicKey);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.asks.delete(queryId);
        // Two different reasons, said apart: a link that went quiet (asleep, a dead socket) and a PC that is there but loaded.
        const quiet = this.silentSeconds(pc.id);
        const secs = Math.round(wait / 1000);
        const error =
          quiet !== undefined && quiet > 90
            ? `offline: "${pc.name}" has been silent for ${quiet} s (asleep, or its link is stale), so it did not answer in time; try again when it is awake.`
            : `busy: "${pc.name}" is online but did not answer ${q.op} within ${secs} s (its server is loaded, or an older KesherAI). Try again in a minute. A call that adds something may already have gone through: check the list before repeating.`;
        // `sent`: it was put on the PC's socket, so a write may have been done there (see sentUnconfirmed in shared).
        resolve({ error, timedOut: true, sent: true });
      }, wait);
      this.asks.set(queryId, {
        pc: pc.id,
        done: (a) => {
          clearTimeout(timer);
          this.asks.delete(queryId);
          resolve("error" in a ? a : { answer: a, pc: pc.name });
        },
      });
      // Straight to the open socket: not written to the queue (this.store), so it is never kept.
      if (!this.sockets.send(pc.id, { t: "deliver", env })) this.asks.get(queryId)?.done({ error: `offline: "${pc.name}" is not online now.` });
    });
  }

  /** A PC's sealed answer to a waiting connector question (only from the PC that was asked). */
  private async connectorAnswer(from: DeviceRow, env: SealedEnvelope, refuse: (code: HubRefusal, id?: string) => void): Promise<void> {
    if (from.kind !== "pc") return refuse("not-allowed", env.id);
    const key = await this.ownKey();
    if (!key) return refuse("cloud-off", env.id);
    let body;
    try {
      body = await openEnvelope(env, key.privateKey, from.publicKey);
    } catch {
      return refuse("bad-frame", env.id);
    }
    this.sockets.send(from.id, { t: "sent", id: env.id, queued: false });
    if (body.type !== "connector_answer") return;
    const ask = this.asks.get(body.queryId);
    // An answer nobody waits for (late, or from another PC) is dropped.
    if (!ask || ask.pc !== from.id) return;
    const { type: _type, ...answer } = body;
    ask.done(answer);
  }

  /**
   * Writes one connector tool call to the activity log (the tool's name and the connection; no arguments).
   *
   * @param tool - The tool's name.
   * @param grantId - The connection.
   */
  noteToolCall(tool: string, grantId: string): void {
    this.audit(`mcp-${tool}`, { deviceId: grantId });
  }

  // ---- the Gemini connector (submit-only; docs/GEMINI_MCP.md) ----

  private geminiRow(): GeminiConnectorRow | undefined {
    try {
      const x = JSON.parse(this.store.getSetting(GEMINI_CONNECTOR) ?? "null") as GeminiConnectorRow | null;
      return x && typeof x.hash === "string" && typeof x.deviceId === "string" ? x : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The address finder on the hub (Roee 12.12 "hub route"; packages/shared/src/link-beacon.ts): a PC leaves its sealed
   * address for one phone's topic. One blob per topic, kept {@link BEACON_TTL_MS}; a topic another PC holds is not
   * taken over while its blob is fresh. The hub sees only the topic and an encrypted blob.
   *
   * @param bearer - The PC's device token.
   * @param body - `{topic, sealed}`: the 40-hex topic (`kai…`) and the sealed address (base64url, at most 1024).
   * @returns `{ok}` or an error (401 unknown device, 403 not a PC, 400 bad topic or blob, 409 another PC's topic, 429).
   */
  async beaconPut(bearer: string | undefined, body: unknown): Promise<{ ok: true } | HubError> {
    const d = await this.deviceForToken(bearer);
    if (!d) return fail(401, "Unknown device.");
    if (d.kind !== "pc") return fail(403, "Only a PC leaves its address.");
    const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const topic = typeof b.topic === "string" ? b.topic : "";
    const sealed = typeof b.sealed === "string" ? b.sealed : "";
    if (!BEACON_TOPIC.test(topic) || !/^[\w-]{16,1024}$/.test(sealed)) return fail(400, "Bad topic or address.");
    if (!this.limits.take(`beacon:${d.id}`, LIMITS.beacon)) return fail(429, "rate-limited");
    const t = this.now();
    const all = this.beacons(t);
    const held = all[topic];
    if (held && held.by !== d.id) return fail(409, "This topic belongs to another PC.");
    all[topic] = { s: sealed, at: t, by: d.id };
    const kept = Object.entries(all).sort((x, y) => y[1].at - x[1].at).slice(0, BEACON_MAX);
    this.store.setSetting(BEACONS, JSON.stringify(Object.fromEntries(kept)));
    return { ok: true };
  }

  /**
   * A phone reads its computer's sealed address by its topic (no key: the topic is unguessable and the blob sealed).
   *
   * @param ip - The caller's address (rate limited per address).
   * @param topic - The 40-hex topic.
   * @returns `{sealed, at}`, or 404 when there is none (or it is older than a day), 400 bad topic, 429.
   */
  async beaconGet(ip: string, topic: string): Promise<{ sealed: string; at: number } | HubError> {
    if (!BEACON_TOPIC.test(topic)) return fail(400, "Bad topic.");
    if (!this.limits.take(`beaconGet:${await this.ipHash(ip)}`, LIMITS.beaconGet)) return fail(429, "rate-limited");
    const b = this.beacons(this.now())[topic];
    return b ? { sealed: b.s, at: b.at } : fail(404, "No address.");
  }

  /** The kept beacons, without the ones older than {@link BEACON_TTL_MS}. */
  private beacons(t: number): Record<string, { s: string; at: number; by: string }> {
    const out: Record<string, { s: string; at: number; by: string }> = {};
    try {
      const raw = JSON.parse(this.store.getSetting(BEACONS) ?? "{}") as Record<string, unknown>;
      for (const [k, v] of Object.entries(raw)) {
        const r = v as { s?: unknown; at?: unknown; by?: unknown };
        if (BEACON_TOPIC.test(k) && typeof r.s === "string" && typeof r.at === "number" && typeof r.by === "string" && t - r.at < BEACON_TTL_MS) out[k] = { s: r.s, at: r.at, by: r.by };
      }
    } catch {
      // A damaged setting reads as none; the next post writes it fresh.
    }
    return out;
  }

  /**
   * A PC makes, revokes or looks at the Gemini connector (Settings › Kesher Cloud › "Connect Gemini"). Making one
   * replaces the last (its old address stops at once). The secret is returned once and only its hash is kept.
   *
   * @param bearer - The PC's device token.
   * @param body - `{ action: "create" | "revoke" | "status" }`.
   * @returns The status, plus the new secret after "create"; or an error.
   */
  async geminiConnector(bearer: string | undefined, body: unknown): Promise<(GeminiConnectorStatus & { secret?: string }) | HubError> {
    const d = await this.deviceForToken(bearer);
    if (!d) return fail(401, "Unknown device.");
    if (d.kind !== "pc") return fail(403, "Only a PC makes the Gemini connector.");
    const action = body && typeof body === "object" ? (body as Record<string, unknown>).action : undefined;
    if (action === "create") {
      if (!this.limits.take(`gemini:${d.id}`, LIMITS.pairStart)) return fail(429, "Too many tries.");
      const secret = randomB64url(32);
      const row: GeminiConnectorRow = { hash: await sha256Hex(secret), deviceId: d.id, createdAt: this.now(), submissions: 0 };
      this.store.setSetting(GEMINI_CONNECTOR, JSON.stringify(row));
      this.store.setSetting(RESEARCH_AGENTS, undefined);
      this.audit("gemini-on", { deviceId: d.id });
      return { ...this.geminiStatus(d.id), secret };
    }
    if (action === "revoke") {
      if (this.geminiRow()) this.audit("gemini-off", { deviceId: d.id });
      this.store.setSetting(GEMINI_CONNECTOR, undefined);
      // Gemini's OAuth connections (research only) end with it.
      this.connector.revokeAudience("gemini");
      this.store.setSetting(RESEARCH_AGENTS, undefined);
      return this.geminiStatus(d.id);
    }
    if (action === "status") {
      // Gemini's last attempts go to the connector's PC (or any PC while there is none): shapes only, no secrets.
      const row = this.geminiRow();
      return { ...this.geminiStatus(d.id), ...(!row || row.deviceId === d.id ? { trace: this.geminiTrace.list() } : {}) };
    }
    return fail(400, "action must be create, revoke or status.");
  }

  private geminiStatus(deviceId: string): GeminiConnectorStatus {
    const r = this.geminiRow();
    if (!r) return { on: false, mine: false, submissions: 0 };
    return { on: true, mine: r.deviceId === deviceId, createdAt: r.createdAt, ...(r.lastAt ? { lastAt: r.lastAt } : {}), submissions: r.submissions };
  }

  /** Whether a PC made the Gemini connector (a Gemini OAuth connection only works while it is on). */
  geminiOn(): boolean {
    return !!this.geminiRow();
  }

  /**
   * Whether a secret from a Gemini connector address is the current one (compared by hash).
   *
   * @param secret - The secret from the address or the `Authorization` header.
   * @returns True when it opens the Gemini connector.
   */
  async geminiVerify(secret: string): Promise<boolean> {
    const r = this.geminiRow();
    if (!r || !/^[\w-]{20,100}$/.test(secret)) return false;
    return (await sha256Hex(secret)) === r.hash;
  }

  /**
   * The Gemini connector's `kesher_submit_research`: a checked submission is packed, cut into parts, each part sealed
   * with the hub's own key to the PC that made the connector, queued (kept up to 7 days while that PC is off) and
   * delivered at once when it is on. The text is in plain form here, in memory, for this call only; the hub keeps its
   * key (a hash) to answer a repeat, and a count and time for the PC's status card.
   *
   * @param sub - The checked submission (research-submit.ts `parseResearchSubmission`).
   * @returns Where it went and whether it was delivered now (or was a repeat), or an error in words.
   */
  async submitResearch(sub: ResearchSubmission): Promise<GeminiSubmitResult> {
    // A research agent's submission (research-agents.ts) closes its lease; a lease of another agent cannot be closed.
    let closed: { state: AgentHubState; events: LeaseEvent[] } | undefined;
    let wasDone = false;
    if (sub.research_id) {
      const st = this.agentState();
      wasDone = st.done.includes(sub.research_id) && !st.leases[sub.research_id];
      const c = closeLease(st, sub.research_id, agentOf(sub.agent, AGENT_LIMITS.agentsMax), this.now());
      if ("error" in c) return { error: c.error };
      closed = c;
    }
    const r = await this.sealToGeminiPc("research", await researchKey(sub), () => packResearch(sub), "The submission is too big even packed; shorten the report.");
    // A repeat of a research already done changes nothing (no second "finished" note on the PC).
    if (closed && !("error" in r) && !(r.duplicate && wasDone)) {
      this.saveAgentState(closed.state);
      await this.sealLeaseEvents(closed.events);
    }
    return r;
  }

  /**
   * The Gemini connector's `kesher_submit_design` (docs/GEMINI_MCP.md, "Designs"): the same path as
   * {@link submitResearch} (sealed parts to the PC, queued while it is off, a repeat answered without sending), for a
   * checked and sanitized design (design-submit.ts `parseDesignSubmission`). The PC tells it from research by its mark.
   *
   * @param d - The checked design.
   * @returns Where it went and whether it was delivered now (or was a repeat), or an error in words.
   */
  async submitDesign(d: DesignSubmission): Promise<GeminiSubmitResult> {
    // A design for a task (`task_id`, design-agents.ts) closes the task's lease, as a research with a research_id does.
    let closed: { state: AgentHubState; events: LeaseEvent[] } | undefined;
    if (d.taskId) {
      const c = closeDesignLease(this.agentState(), d.taskId, agentOf(d.agent, AGENT_LIMITS.agentsMax), this.now());
      if ("error" in c) return { error: c.error };
      closed = c;
    }
    const r = await this.sealToGeminiPc("design", await designKey(d), () => packDesign(d), "The design is too big even packed; use fewer inline images or send the variants in separate calls.");
    // A repeat changes nothing; each variant of one task closes the same lease again (harmless).
    if (closed && !("error" in r) && !r.duplicate) {
      this.saveAgentState(closed.state);
      await this.sealLeaseEvents(closed.events);
    }
    return r;
  }

  /**
   * The Gemini connector's `kesher_submit_code` (docs/GEMINI_MCP.md, "Code"): a diff whose shape the caller already checked
   * (code-agents.ts `checkCodeDiff`). The task must be leased to this agent; the lease closes and the diff goes to the PC,
   * sealed like a design. The PC checks it against the repository and answers by offering the task once more (with the
   * reason) when it refuses the diff.
   *
   * @param c - The checked submission.
   * @returns Where it went and whether it was delivered now (or was a repeat), or an error in words.
   */
  async submitCode(c: CodeSubmission): Promise<GeminiSubmitResult> {
    const closed = closeCodeLease(this.agentState(), c.taskId, agentOf(c.agent, AGENT_LIMITS.agentsMax), this.now());
    if ("error" in closed) return { error: closed.error };
    const r = await this.sealToGeminiPc("code", await codeKey(c), () => packCode(c), "The diff is too big even packed; change less.");
    if (!("error" in r) && !r.duplicate) {
      this.saveAgentState(closed.state);
      await this.sealLeaseEvents(closed.events);
    }
    return r;
  }

  /** Seals packed parts to the Gemini connector's PC (see {@link submitResearch}); `what` names the rate limit and audit line. */
  private async sealToGeminiPc(what: "research" | "design" | "code", key: string, pack: () => Promise<string[] | undefined>, tooBig: string): Promise<GeminiSubmitResult> {
    if (this.paused) return { error: "The hub is paused." };
    const row = this.geminiRow();
    const pc = row ? this.store.device(row.deviceId) : undefined;
    if (!row || !pc) return { error: "The Gemini connector is not set up (KesherAI › Settings › Kesher Cloud › Connect Gemini)." };
    let seen: string[] = [];
    try {
      const x = JSON.parse(this.store.getSetting(RESEARCH_SEEN) ?? "[]") as unknown;
      if (Array.isArray(x)) seen = x.filter((k): k is string => typeof k === "string");
    } catch {
      /* a broken list starts again */
    }
    if (seen.includes(key)) return { subId: key.slice(0, 16), pc: pc.name, delivered: false, parts: 0, duplicate: true };
    if (!this.limits.take(`${what}:${row.deviceId}`, LIMITS.task)) return { error: `Too many ${what} submissions in an hour; try again later.` };
    const parts = await pack();
    if (!parts) return { error: tooBig };
    const hubKey = await this.ownKey();
    if (!hubKey) return { error: "The hub has no key yet." };
    const subId = randomB64url(12);
    const t = this.now();
    let delivered = true;
    for (const [part, data] of parts.entries()) {
      // Designs ride the same sealed kind: the PC tells them apart by the mark inside the packed JSON.
      const env = await sealMessage({ from: "hub", to: pc.id, kind: "research_part" }, { type: "research_part", subId, part, parts: parts.length, data }, hubKey.privateKey, pc.publicKey);
      this.store.enqueue({ id: env.id, to: pc.id, from: "hub", kind: "research_part", expiresAt: t + env.ttl * 1000, env: JSON.stringify(env), createdAt: t + part });
      delivered = this.sockets.send(pc.id, { t: "deliver", env }) && delivered;
    }
    this.store.setSetting(RESEARCH_SEEN, JSON.stringify([...seen, key].slice(-50)));
    this.store.setSetting(GEMINI_CONNECTOR, JSON.stringify({ ...row, lastAt: t, submissions: row.submissions + 1 }));
    this.audit(`mcp-kesher_submit_${what}`, { deviceId: pc.id });
    return { subId, pc: pc.name, delivered, parts: parts.length, duplicate: false };
  }

  // ---- research agents (docs/GEMINI_MCP.md, "Research agents") ----

  /** Outbox parts being put together, by rev (memory only; a half outbox is dropped after 10 minutes). */
  private outboxParts = new Map<string, { from: string; parts: (string | undefined)[]; at: number }>();

  private agentState(): AgentHubState {
    try {
      const x = JSON.parse(this.store.getSetting(RESEARCH_AGENTS) ?? "null") as AgentHubState | null;
      if (x && typeof x === "object" && x.leases && typeof x.leases === "object" && Array.isArray(x.done)) return x;
    } catch {
      /* a broken row starts again */
    }
    return { leases: {}, done: [] };
  }

  private saveAgentState(s: AgentHubState): void {
    this.store.setSetting(RESEARCH_AGENTS, JSON.stringify(s));
  }

  /** Seals lease events to the Gemini connector's PC, queued (kept while it is off) and delivered at once when it is on. */
  private async sealLeaseEvents(events: LeaseEvent[]): Promise<void> {
    const row = this.geminiRow();
    const pc = row ? this.store.device(row.deviceId) : undefined;
    const hubKey = await this.ownKey();
    if (!events.length || !pc || !hubKey) return;
    const t = this.now();
    const env = await sealMessage({ from: "hub", to: pc.id, kind: "research_lease" }, { type: "research_lease", events }, hubKey.privateKey, pc.publicKey);
    this.store.enqueue({ id: env.id, to: pc.id, from: "hub", kind: "research_lease", expiresAt: t + env.ttl * 1000, env: JSON.stringify(env), createdAt: t });
    this.sockets.send(pc.id, { t: "deliver", env });
  }

  /**
   * One sealed part of the research agents' outbox, only from the PC that made the Gemini connector. When all parts of
   * a rev are in, it is unpacked, checked (research-agents.ts `parseOutbox`) and replaces the last outbox.
   */
  private async researchOutbox(from: DeviceRow, env: SealedEnvelope, refuse: (code: HubRefusal, id?: string) => void): Promise<void> {
    const row = this.geminiRow();
    if (from.kind !== "pc" || !row || row.deviceId !== from.id) return refuse("not-allowed", env.id);
    const key = await this.ownKey();
    if (!key) return refuse("cloud-off", env.id);
    let body;
    try {
      body = await openEnvelope(env, key.privateKey, from.publicKey);
    } catch {
      return refuse("bad-frame", env.id);
    }
    this.sockets.send(from.id, { t: "sent", id: env.id, queued: false });
    if (body.type !== "research_outbox") return;
    const t = this.now();
    for (const [rev, x] of this.outboxParts) if (x.at < t - 600_000 || rev !== body.rev) this.outboxParts.delete(rev);
    const got = this.outboxParts.get(body.rev) ?? { from: from.id, parts: new Array<string | undefined>(body.parts).fill(undefined), at: t };
    if (got.parts.length !== body.parts || body.parts > OUTBOX_PARTS) return;
    got.parts[body.part] = body.data;
    this.outboxParts.set(body.rev, got);
    if (got.parts.some((p) => p === undefined)) return;
    this.outboxParts.delete(body.rev);
    const ob = parseOutbox(await unpackJson(got.parts as string[], AGENT_LIMITS.outboxBytes));
    if (!ob || ob.rev !== body.rev) return;
    this.saveAgentState(applyOutbox(this.agentState(), ob));
    this.audit("research-outbox", { deviceId: from.id });
  }

  /**
   * The Gemini connector's `kesher_next_research`: the next prompt of the PC's outbox, leased to this agent (or the one
   * it already holds), or `{idle: true}` ({@link nextResearchBatch} with a count of 1).
   *
   * @param agentArg - The `agent` argument (one letter of the agents in use).
   * @param format - "text" for the plain-text pull address, else the tool's prompt.
   * @returns The answer, or an error in words.
   */
  async nextResearch(agentArg: unknown, format: PullFormat = "tool"): Promise<PullAnswer | { error: string }> {
    const r = await this.nextResearchBatch(agentArg, format, 1);
    return "items" in r ? r.items[0]! : r;
  }

  /**
   * `kesher_next_research` with `count` (and the pull address's `?n=`): up to `count` prompts of the PC's outbox, leased
   * to this agent; the ones it already holds come back first (research-agents.ts `pullBatch`). Rate limited per call
   * (30 calls an hour, all agents); every lease change is sealed to the PC.
   *
   * @param agentArg - The `agent` argument (one letter of the agents in use).
   * @param format - "text" for the plain-text pull address (`GET /g/<secret>/<agent>`; the reports go into the chat),
   *   else the tool's prompts. The leases are the same either way.
   * @param count - How many prompts at most (checked by the caller: 1 to 5).
   * @returns The items (at least one), `{idle: true}`, or an error in words.
   */
  async nextResearchBatch(agentArg: unknown, format: PullFormat, count: number): Promise<{ items: PullItem[] } | { idle: true } | { error: string }> {
    if (this.paused) return { error: "The hub is paused." };
    const row = this.geminiRow();
    if (!row || !this.store.device(row.deviceId)) return { error: "The Gemini connector is not set up (KesherAI › Settings › Kesher Cloud › Connect Gemini)." };
    const st = this.agentState();
    const agents = st.outbox?.agents ?? AGENT_LIMITS.agentsDefault;
    const agent = agentOf(agentArg, agents);
    if (!agent) return { error: `agent must be one letter from A to ${String.fromCharCode(64 + agents)} (KesherAI › Tasks › Research › Agents).` };
    if (!this.limits.take(`researchPull:${row.deviceId}`, LIMITS.researchPull)) return { error: "Too many kesher_next_research calls in an hour; try again later." };
    const r = pullBatch(st, agent, this.now(), count, format);
    this.saveAgentState(r.state);
    await this.sealLeaseEvents(r.events);
    this.audit(format === "text" ? "gemini-pull-text" : "mcp-kesher_next_research", { deviceId: row.deviceId });
    return r.items.length ? { items: r.items } : { idle: true };
  }

  /**
   * The Gemini connector's `kesher_next_design` (and `/g/<secret>/<agent>/design?n=`): up to `count` design tasks of the
   * PC's outbox, leased to this agent as research prompts are ({@link nextResearchBatch}); the ones it holds come back
   * first. Shares the research pull's rate limit (30 calls an hour, all agents); every lease change is sealed to the PC.
   *
   * @param agentArg - The `agent` argument (one letter of the agents in use).
   * @param format - "text" for the plain-text address (the design is written in the chat), else the tool's prompts.
   * @param count - How many tasks at most (checked by the caller: 1 to 5).
   * @returns The items (at least one), `{idle: true}`, or an error in words.
   */
  async nextDesignBatch(agentArg: unknown, format: PullFormat, count: number): Promise<{ items: PullItem[] } | { idle: true } | { error: string }> {
    if (this.paused) return { error: "The hub is paused." };
    const row = this.geminiRow();
    if (!row || !this.store.device(row.deviceId)) return { error: "The Gemini connector is not set up (KesherAI › Settings › Kesher Cloud › Connect Gemini)." };
    const st = this.agentState();
    const agents = st.outbox?.agents ?? AGENT_LIMITS.agentsDefault;
    const agent = agentOf(agentArg, agents);
    if (!agent) return { error: `agent must be one letter from A to ${String.fromCharCode(64 + agents)} (KesherAI › Tasks › Research › Agents).` };
    if (!this.limits.take(`researchPull:${row.deviceId}`, LIMITS.researchPull)) return { error: "Too many kesher_next_design calls in an hour; try again later." };
    const r = pullDesigns(st, agent, this.now(), count, format);
    this.saveAgentState(r.state);
    await this.sealLeaseEvents(r.events);
    this.audit(format === "text" ? "gemini-design-pull-text" : "mcp-kesher_next_design", { deviceId: row.deviceId });
    return r.items.length ? { items: r.items } : { idle: true };
  }

  /**
   * The Gemini connector's `kesher_next_code`: the one code task of the PC's outbox leased to this agent (the one it holds
   * comes back first), as design tasks are ({@link nextDesignBatch}). Shares the research pull's rate limit; every lease
   * change is sealed to the PC.
   *
   * @param agentArg - The `agent` argument (one letter of the agents in use).
   * @returns The item, `{idle: true}`, or an error in words.
   */
  async nextCode(agentArg: unknown): Promise<{ items: PullItem[] } | { idle: true } | { error: string }> {
    if (this.paused) return { error: "The hub is paused." };
    const row = this.geminiRow();
    if (!row || !this.store.device(row.deviceId)) return { error: "The Gemini connector is not set up (KesherAI › Settings › Kesher Cloud › Connect Gemini)." };
    const st = this.agentState();
    const agent = agentOf(agentArg, AGENT_LIMITS.agentsMax);
    if (!agent) return { error: "agent must be one letter from A to H." };
    if (!this.limits.take(`researchPull:${row.deviceId}`, LIMITS.researchPull)) return { error: "Too many kesher_next_code calls in an hour; try again later." };
    const r = pullCodes(st, agent, this.now());
    this.saveAgentState(r.state);
    await this.sealLeaseEvents(r.events);
    this.audit("mcp-kesher_next_code", { deviceId: row.deviceId });
    return r.items.length ? { items: r.items } : { idle: true };
  }

  // ---- upkeep ----

  /**
   * The hourly look for a PC that has been off for hours while work waits for it: one plain note to the owner's phones
   * ("Home PC has been offline for 7 hours, 3 tasks waiting"), once per outage, never inside the PC's quiet hours
   * (the hub looks again an hour later, so the note comes right after they end). Counts only; sent only to phones
   * that turned notifications on. Best effort: a refused write or push never stops the cleanup.
   *
   * @returns How many notes were sent.
   */
  async offlineNotices(): Promise<number> {
    const vapid = this.deps.config.vapid;
    if (!vapid || this.paused) return 0;
    const t = this.now();
    const devices = this.store.devices();
    const phones = devices.filter((d) => d.kind === "phone" && Hub.reachable(d) && this.pushSub(d.id));
    if (!phones.length) return 0;
    let sent = 0;
    for (const pc of devices.filter((d) => d.kind === "pc" && Hub.reachable(d))) {
      const lastSeen = this.withLive(pc).lastSeen;
      const key = `offnote:${pc.id}`;
      const told = Number(this.store.getSetting(key));
      const due = offlineNoticeDue({
        now: t,
        online: this.sockets.isOnline(pc.id),
        ...(lastSeen !== undefined ? { lastSeen } : {}),
        queuedTasks: this.store.queued(pc.id).filter((q) => q.kind === "task" && q.expiresAt > t).length,
        ...(pc.quiet ? { quiet: pc.quiet } : {}),
        ...(Number.isFinite(told) && told > 0 ? { toldFor: told } : {}),
      });
      if (!due || lastSeen === undefined) continue;
      try {
        this.store.setSetting(key, String(lastSeen));
      } catch (e) {
        if (!storageCode(e)) throw e;
        continue;
      }
      for (const ph of phones) {
        const sub = this.pushSub(ph.id);
        if (!sub) continue;
        try {
          const status = await sendNotice(sub, offlineNoticeText(due, pc.name, sub.lang === "he"), vapid, { fetch: this.deps.fetchPush ?? fetch.bind(globalThis), now: t });
          if (status === 404 || status === 410) this.store.setSetting(pushKey(ph.id), undefined);
          else if (status < 400) sent++;
        } catch {
          this.audit("push-failed", { deviceId: ph.id });
        }
      }
    }
    return sent;
  }

  /**
   * The cron's cleanup (hourly): old sessions, pairings, tickets, expired messages and audit lines. Skipped (nothing
   * read or written) within {@link HUB_TIMES.cleanupGap} of the last run, and within {@link HUB_TIMES.cleanupIdle}
   * when nothing that can expire was written since; memory (snapshots, the activity ring, used tickets) is cleaned
   * on every call.
   *
   * @returns How many expired messages were deleted, or undefined when storage was skipped.
   */
  cleanup(): number | undefined {
    const t = this.now();
    let expired = 0;
    for (const [id, list] of this.pending) {
      const keep = list.filter((q) => q.expiresAt > t);
      if (keep.length === list.length) continue;
      expired += list.length - keep.length;
      this.pending.set(id, keep);
      this.markPending(id);
    }
    this.agentRing.pruneAgentEvents(t - HUB_LIMITS.agentKeepMs);
    for (const [n, until] of this.usedTickets) if (until <= t) this.usedTickets.delete(n);
    for (const [n, x] of this.ticketDevices) if (x.until <= t) this.ticketDevices.delete(n);
    const since = t - this.cleanedAt;
    if (since < HUB_TIMES.cleanupGap || (since < HUB_TIMES.cleanupIdle && this.store.expiringWrites === this.cleanedWrites)) return expired || undefined;
    this.store.pruneSessions(t - HUB_TIMES.sessionIdle, t - HUB_TIMES.sessionMax);
    this.store.prunePairings(t);
    this.store.pruneTickets(t);
    this.store.pruneAudit(t - HUB_TIMES.audit);
    this.store.pruneAgentEvents(t - HUB_LIMITS.agentKeepMs);
    this.connector.cleanup();
    const pruned = this.store.pruneQueue(t);
    this.cleanedAt = t;
    this.cleanedWrites = this.store.expiringWrites;
    return pruned + expired;
  }
}
