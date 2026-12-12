/**
 * What the hub keeps, behind one small interface: the Durable Object's SQLite in production (`sql-store.ts`) and
 * {@link MemoryStore} in tests. Only metadata, hashes and sealed messages; never a token, a task text or a result
 * (docs/RESEARCH_LOG.md, "Kesher Cloud hub", addendum).
 */
import type { HubAgent, HubDeviceKind, HubOptIn, SealedKind } from "../../../packages/shared/src/hub.js";
import type { AwayNote } from "../../../packages/shared/src/device-status.js";
import type { DowntimeRecord, QuietHint } from "../../../packages/shared/src/pc-downtime.js";

/** A paired device. Times are ms since 1970. */
export interface DeviceRow {
  id: string;
  name: string;
  kind: HubDeviceKind;
  /** ECDH public key, raw base64url. */
  publicKey: string;
  /** SHA-256 hex of the device token; the token itself is never stored. */
  tokenHash: string;
  tokenIssuedAt: number;
  createdAt: number;
  lastSeen?: number;
  /** What it last reported. */
  busy: boolean;
  optIn: HubOptIn;
  agents: HubAgent[];
  version?: string;
  /** It said it is going to sleep or shut down (ms) and what was running; cleared when it is back. */
  away?: { at: number; note: AwayNote };
  /** The PC's last downtime, as it told in its hello (shown on the phone and hub page, and the morning data). */
  down?: DowntimeRecord;
  /** Its quiet hours, so the hub never sends the "PC offline" note inside them. */
  quiet?: QuietHint;
}

/** A signed-in browser session (hash of the cookie value). */
export interface SessionRow {
  hash: string;
  createdAt: number;
  lastUsed: number;
}

/** A pairing in progress (RFC 8628 style): the code and the poll secret are kept as hashes. */
export interface PairingRow {
  codeHash: string;
  pollHash: string;
  publicKey: string;
  kind: HubDeviceKind;
  name: string;
  expiresAt: number;
  approved: boolean;
}

/** A one-use socket ticket (hash), 60 seconds. */
export interface TicketRow {
  hash: string;
  deviceId: string;
  expiresAt: number;
}

/** A sealed message waiting for its recipient's ack. */
export interface QueuedRow {
  id: string;
  to: string;
  from: string;
  kind: SealedKind;
  expiresAt: number;
  /** The envelope as JSON (sealed). */
  env: string;
  createdAt: number;
}

/**
 * One sealed batch of live agent activity for one viewer (`to`) about one run of a PC (`from`). The hub keeps a short
 * ring per (viewer, PC, run): the newest heartbeat (`n` = 0) and batches up to 50 events, 7 days at most.
 */
export interface AgentEventRow {
  /** The hub's order number (catch-up with `GET /api/agents?since=`). */
  seq: number;
  to: string;
  from: string;
  run: string;
  /** Events in it (0 = heartbeat). */
  n: number;
  /** The envelope as JSON (sealed). */
  env: string;
  createdAt: number;
}

/** One audit line: metadata only (no task text, no result, no email). */
export interface AuditRow {
  ts: number;
  action: string;
  deviceId?: string;
  /** Salted hash of the IP, shortened. */
  ipHash?: string;
}

/** An OAuth client that registered itself (RFC 7591) for the Claude connector: a public client, no secret. */
export interface OauthClientRow {
  id: string;
  /** The name it gave (shown on the approval screen and in "Connected apps"). */
  name: string;
  redirectUris: string[];
  createdAt: number;
}

/** A one-use authorization code (hash), 60 seconds, bound to its client, redirect URI and PKCE challenge. */
export interface OauthCodeRow {
  hash: string;
  clientId: string;
  redirectUri: string;
  /** PKCE S256 challenge. */
  challenge: string;
  expiresAt: number;
}

/**
 * One approved connection ("Connected apps"): its current access token and refresh token, as hashes. Revoking deletes
 * the row, so both stop at once. The refresh token before the current one is kept (hash) to notice reuse.
 */
export interface OauthGrantRow {
  id: string;
  clientId: string;
  name: string;
  createdAt: number;
  lastUsed: number;
  accessHash: string;
  accessExpiresAt: number;
  refreshHash: string;
  prevRefreshHash?: string;
  refreshExpiresAt: number;
  /** Its scope (oauth.ts): `hub` (the full connector; also when missing, rows from before 30.11) or the Gemini scopes. */
  scope?: string;
}

/** The hub's storage. Synchronous, like the Durable Object's SQLite API. */
export interface HubStore {
  getSetting(key: string): string | undefined;
  setSetting(key: string, value: string | undefined): void;

  devices(): DeviceRow[];
  device(id: string): DeviceRow | undefined;
  deviceByTokenHash(hash: string): DeviceRow | undefined;
  putDevice(row: DeviceRow): void;
  deleteDevice(id: string): void;

  putSession(row: SessionRow): void;
  session(hash: string): SessionRow | undefined;
  deleteSession(hash: string): void;
  deleteAllSessions(): void;
  pruneSessions(idleBefore: number, createdBefore: number): void;

  putPairing(row: PairingRow): void;
  pairingByCode(codeHash: string): PairingRow | undefined;
  pairingByPoll(pollHash: string): PairingRow | undefined;
  deletePairing(codeHash: string): void;
  pairingCount(now: number): number;
  prunePairings(now: number): void;

  putTicket(row: TicketRow): void;
  /** Returns the ticket and deletes it (one use). */
  takeTicket(hash: string): TicketRow | undefined;
  pruneTickets(now: number): void;

  /** Adds a message; false when that id is already queued. */
  enqueue(row: QueuedRow): boolean;
  /** Messages for one device, oldest first. */
  queued(to: string): QueuedRow[];
  /** Deletes one message (on ack); true when it was there. */
      dequeue(to: string, id: string): boolean;
      /** Deletes older queued rows of the same kind and sender for a recipient (coalescing high-frequency updates). */
      dequeueReplacing(to: string, from: string, kind: SealedKind): number;
      dropQueueFor(to: string): void;
  dropQueue(): void;
  pruneQueue(now: number): number;
  queueCount(): number;

  audit(row: AuditRow): void;
  auditList(limit: number): AuditRow[];
  pruneAudit(before: number): void;

  /**
   * Keeps one activity batch and trims its run's ring: an older heartbeat of the run goes, and the oldest batches go
   * while the run holds more than `maxEvents` events.
   *
   * @returns The row with its new order number.
   */
  addAgentEvent(row: Omit<AgentEventRow, "seq">, maxEvents: number): AgentEventRow;
  /** A viewer's batches after `since`, oldest first, at most `limit`. */
  agentEvents(to: string, since: number, limit: number): AgentEventRow[];
  /** Deletes the batches to or from a device. */
  dropAgentEventsFor(deviceId: string): void;
  dropAgentEvents(): void;
  /** Keeps only the newest `max` agent-event rows in all, evicting the oldest first. */
  capAgentEvents(max: number): void;
  pruneAgentEvents(before: number): number;
  /** How many batches are kept, and how many were written since a time (the free plan's write counter). */
  agentEventCount(since?: number): number;

  putOauthClient(row: OauthClientRow): void;
  oauthClient(id: string): OauthClientRow | undefined;
  oauthClientCount(): number;
  /** Deletes clients made before a time that no connection uses (Claude registers anew on each fresh connection). */
  pruneOauthClients(before: number): void;
  putOauthCode(row: OauthCodeRow): void;
  /** Returns the code and deletes it (one use). */
  takeOauthCode(hash: string): OauthCodeRow | undefined;
  pruneOauthCodes(now: number): void;
  putGrant(row: OauthGrantRow): void;
  grants(): OauthGrantRow[];
  grantByAccess(hash: string): OauthGrantRow | undefined;
  /** The grant whose current or previous refresh token has this hash. */
  grantByRefresh(hash: string): OauthGrantRow | undefined;
  deleteGrant(id: string): boolean;
  deleteAllGrants(): void;
  /** Deletes grants whose refresh token expired. */
  pruneGrants(now: number): void;
}

/** The store in memory, for tests (same behaviour as the SQLite one); the hub also keeps live agent activity in one. */
export class MemoryStore implements HubStore {
  private settings = new Map<string, string>();
  private devs = new Map<string, DeviceRow>();
  private sessions = new Map<string, SessionRow>();
  private pairings = new Map<string, PairingRow>();
  private tickets = new Map<string, TicketRow>();
  private queue: QueuedRow[] = [];
  private log: AuditRow[] = [];
  private agentRows: AgentEventRow[] = [];
  private agentSeq: number;
  private clients = new Map<string, OauthClientRow>();
  private codes = new Map<string, OauthCodeRow>();
  private grantRows = new Map<string, OauthGrantRow>();

  /** @param seqStart - The agent-event order number to count up from (the hub's live ring starts at its wake time). */
  constructor(seqStart = 0) {
    this.agentSeq = seqStart;
  }

  /** @inheritdoc */
  getSetting(key: string): string | undefined {
    return this.settings.get(key);
  }
  /** @inheritdoc */
  setSetting(key: string, value: string | undefined): void {
    if (value === undefined) this.settings.delete(key);
    else this.settings.set(key, value);
  }
  /** @inheritdoc */
  devices(): DeviceRow[] {
    return [...this.devs.values()].map((d) => structuredClone(d));
  }
  /** @inheritdoc */
  device(id: string): DeviceRow | undefined {
    const d = this.devs.get(id);
    return d && structuredClone(d);
  }
  /** @inheritdoc */
  deviceByTokenHash(hash: string): DeviceRow | undefined {
    return this.devices().find((d) => d.tokenHash === hash);
  }
  /** @inheritdoc */
  putDevice(row: DeviceRow): void {
    this.devs.set(row.id, structuredClone(row));
  }
  /** @inheritdoc */
  deleteDevice(id: string): void {
    this.devs.delete(id);
  }
  /** @inheritdoc */
  putSession(row: SessionRow): void {
    this.sessions.set(row.hash, { ...row });
  }
  /** @inheritdoc */
  session(hash: string): SessionRow | undefined {
    const s = this.sessions.get(hash);
    return s && { ...s };
  }
  /** @inheritdoc */
  deleteSession(hash: string): void {
    this.sessions.delete(hash);
  }
  /** @inheritdoc */
  deleteAllSessions(): void {
    this.sessions.clear();
  }
  /** @inheritdoc */
  pruneSessions(idleBefore: number, createdBefore: number): void {
    for (const [k, s] of this.sessions) if (s.lastUsed < idleBefore || s.createdAt < createdBefore) this.sessions.delete(k);
  }
  /** @inheritdoc */
  putPairing(row: PairingRow): void {
    this.pairings.set(row.codeHash, { ...row });
  }
  /** @inheritdoc */
  pairingByCode(codeHash: string): PairingRow | undefined {
    const p = this.pairings.get(codeHash);
    return p && { ...p };
  }
  /** @inheritdoc */
  pairingByPoll(pollHash: string): PairingRow | undefined {
    const p = [...this.pairings.values()].find((x) => x.pollHash === pollHash);
    return p && { ...p };
  }
  /** @inheritdoc */
  deletePairing(codeHash: string): void {
    this.pairings.delete(codeHash);
  }
  /** @inheritdoc */
  pairingCount(now: number): number {
    return [...this.pairings.values()].filter((p) => p.expiresAt > now).length;
  }
  /** @inheritdoc */
  prunePairings(now: number): void {
    for (const [k, p] of this.pairings) if (p.expiresAt <= now) this.pairings.delete(k);
  }
  /** @inheritdoc */
  putTicket(row: TicketRow): void {
    this.tickets.set(row.hash, { ...row });
  }
  /** @inheritdoc */
  takeTicket(hash: string): TicketRow | undefined {
    const t = this.tickets.get(hash);
    this.tickets.delete(hash);
    return t;
  }
  /** @inheritdoc */
  pruneTickets(now: number): void {
    for (const [k, t] of this.tickets) if (t.expiresAt <= now) this.tickets.delete(k);
  }
  /** @inheritdoc */
  enqueue(row: QueuedRow): boolean {
    if (this.queue.some((q) => q.id === row.id)) return false;
    this.queue.push({ ...row });
    return true;
  }
  /** @inheritdoc */
  queued(to: string): QueuedRow[] {
    return this.queue.filter((q) => q.to === to).sort((a, b) => a.createdAt - b.createdAt).map((q) => ({ ...q }));
  }
  /** @inheritdoc */
      dequeue(to: string, id: string): boolean {
        const n = this.queue.length;
        this.queue = this.queue.filter((q) => !(q.to === to && q.id === id));
        return this.queue.length < n;
      }
      /** @inheritdoc */
      dequeueReplacing(to: string, from: string, kind: SealedKind): number {
        const n = this.queue.length;
        this.queue = this.queue.filter((q) => !(q.to === to && q.from === from && q.kind === kind));
        return n - this.queue.length;
      }
      /** @inheritdoc */
      dropQueueFor(to: string): void {
    this.queue = this.queue.filter((q) => q.to !== to && q.from !== to);
  }
  /** @inheritdoc */
  dropQueue(): void {
    this.queue = [];
  }
  /** @inheritdoc */
  pruneQueue(now: number): number {
    const n = this.queue.length;
    this.queue = this.queue.filter((q) => q.expiresAt > now);
    return n - this.queue.length;
  }
  /** @inheritdoc */
  queueCount(): number {
    return this.queue.length;
  }
  /** @inheritdoc */
  audit(row: AuditRow): void {
    this.log.push({ ...row });
  }
  /** @inheritdoc */
  auditList(limit: number): AuditRow[] {
    return this.log.slice(-limit).reverse();
  }
  /** @inheritdoc */
  pruneAudit(before: number): void {
    this.log = this.log.filter((a) => a.ts >= before);
  }
  /** @inheritdoc */
  addAgentEvent(row: Omit<AgentEventRow, "seq">, maxEvents: number): AgentEventRow {
    const added = { ...row, seq: ++this.agentSeq };
    const same = (r: AgentEventRow) => r.to === row.to && r.from === row.from && r.run === row.run;
    if (row.n === 0) this.agentRows = this.agentRows.filter((r) => !(same(r) && r.n === 0));
    this.agentRows.push(added);
    let total = 0;
    const keep = new Set<number>();
    for (const r of this.agentRows.filter(same).reverse()) {
      if (r.n === 0) keep.add(r.seq);
      else if ((total += r.n) <= maxEvents || r.seq === added.seq) keep.add(r.seq);
    }
    this.agentRows = this.agentRows.filter((r) => !same(r) || keep.has(r.seq));
    return { ...added };
  }
  /** @inheritdoc */
  agentEvents(to: string, since: number, limit: number): AgentEventRow[] {
    return this.agentRows.filter((r) => r.to === to && r.seq > since).slice(0, limit).map((r) => ({ ...r }));
  }
  /** @inheritdoc */
  dropAgentEventsFor(deviceId: string): void {
    this.agentRows = this.agentRows.filter((r) => r.to !== deviceId && r.from !== deviceId);
  }
  /** @inheritdoc */
  dropAgentEvents(): void {
    this.agentRows = [];
  }
  /** @inheritdoc */
  capAgentEvents(max: number): void {
    if (this.agentRows.length > max) this.agentRows = this.agentRows.slice(-max);
  }
  /** @inheritdoc */
  pruneAgentEvents(before: number): number {
    const n = this.agentRows.length;
    this.agentRows = this.agentRows.filter((r) => r.createdAt >= before);
    return n - this.agentRows.length;
  }
  /** @inheritdoc */
  agentEventCount(since?: number): number {
    return since === undefined ? this.agentRows.length : this.agentRows.filter((r) => r.createdAt >= since).length;
  }
  /** @inheritdoc */
  putOauthClient(row: OauthClientRow): void {
    this.clients.set(row.id, structuredClone(row));
  }
  /** @inheritdoc */
  oauthClient(id: string): OauthClientRow | undefined {
    const c = this.clients.get(id);
    return c && structuredClone(c);
  }
  /** @inheritdoc */
  oauthClientCount(): number {
    return this.clients.size;
  }
  /** @inheritdoc */
  pruneOauthClients(before: number): void {
    const used = new Set([...this.grantRows.values()].map((g) => g.clientId));
    for (const [k, c] of this.clients) if (c.createdAt < before && !used.has(k)) this.clients.delete(k);
  }
  /** @inheritdoc */
  putOauthCode(row: OauthCodeRow): void {
    this.codes.set(row.hash, { ...row });
  }
  /** @inheritdoc */
  takeOauthCode(hash: string): OauthCodeRow | undefined {
    const c = this.codes.get(hash);
    this.codes.delete(hash);
    return c;
  }
  /** @inheritdoc */
  pruneOauthCodes(now: number): void {
    for (const [k, c] of this.codes) if (c.expiresAt <= now) this.codes.delete(k);
  }
  /** @inheritdoc */
  putGrant(row: OauthGrantRow): void {
    this.grantRows.set(row.id, { ...row });
  }
  /** @inheritdoc */
  grants(): OauthGrantRow[] {
    return [...this.grantRows.values()].map((g) => ({ ...g })).sort((a, b) => a.createdAt - b.createdAt);
  }
  /** @inheritdoc */
  grantByAccess(hash: string): OauthGrantRow | undefined {
    return this.grants().find((g) => g.accessHash === hash);
  }
  /** @inheritdoc */
  grantByRefresh(hash: string): OauthGrantRow | undefined {
    return this.grants().find((g) => g.refreshHash === hash || g.prevRefreshHash === hash);
  }
  /** @inheritdoc */
  deleteGrant(id: string): boolean {
    return this.grantRows.delete(id);
  }
  /** @inheritdoc */
  deleteAllGrants(): void {
    this.grantRows.clear();
  }
  /** @inheritdoc */
  pruneGrants(now: number): void {
    for (const [k, g] of this.grantRows) if (g.refreshExpiresAt <= now) this.grantRows.delete(k);
  }
}
