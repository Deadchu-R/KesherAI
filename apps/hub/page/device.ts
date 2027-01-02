/**
 * The hub page as a paired device. The hub never holds task text, so the page that sends tasks is itself a device
 * (kind "phone"): it keeps its own key (a non-extractable WebCrypto key in IndexedDB), pairs by code like any other
 * device, seals each task to the PC it routes to (or to the hub for the Claude cloud path), and keeps the tasks and
 * their results here in the browser ("the tasks and history are kept on your phone"). Same protocol and sealing code
 * as the PC and the phone app (`packages/shared/src/hub-*.ts`, compiled with this page).
 */
import { applyPcSnapshot, handToApp, type ProvidersBridge } from "../../../packages/shared/src/phone-providers.js";
import { generateHubKeys, keyFingerprint, openEnvelope, openOwn, randomB64url, ReplayGuard, sealMessage, sealToSelf, type HubCryptoKey } from "../../../packages/shared/src/hub-crypto.js";
import { CompanionDesk } from "./companion.js";
import { dropLocalPush } from "./push.js";
import { get, put, type PcKeys } from "./kv.js";
import type { TaskChatAnswer, TaskChatPartial } from "../../../packages/shared/src/hub-task-chat.js";
import type { HubTimeLeft } from "../../../packages/shared/src/hub-time.js";
import { DEFAULT_OPT_IN, HUB_LIMITS, syncPinger, type HubClaudeRunning, type HubProvider, type HubClaudeSession, type SealedBody, type HubApproval, type HubBoardCommand, type HubBoardItem, type HubCommandAction, type HubExecutor, type HubInboxTask, type HubFrame, type HubIfOffline, type HubPresence, type HubRefusal, type SealedEnvelope } from "../../../packages/shared/src/hub-protocol.js";
import { chooseRoute, type RouteDecision } from "../../../packages/shared/src/hub-route.js";
import { applyAgentBatch, RUN_STARTING_MS, runStarting, type AgentCard } from "../../../packages/shared/src/hub-agents.js";
import { sameLabel, type AgentLabel } from "../../../packages/shared/src/agent-label.js";
import { cleanPresenceList, cleanSavedTasks } from "./page-input.js";
import { inboxMetaOf, sameInboxReport, type InboxMeta } from "../../../packages/shared/src/hub-work.js";
import type { AssignTo } from "../../../packages/shared/src/task-assign.js";
import type { ProviderQuota } from "../../../packages/shared/src/provider-quotas.js";
import { RunUndo } from "../../../packages/shared/src/run-undo.js";
import type { DriveMark } from "./drive-view.js";
import { rememberDirect } from "./direct.js";
import type { RelayKeys } from "../../../packages/shared/src/relay-keys.js";
import { makeTransports, pairChannel, type RelaySocket, type RelayTransport } from "../../../packages/shared/src/relay-transport.js";
import { countUse, RELAY_PATH_LABELS, RelayRouter, type RelayPath, type RelayUse } from "../../../packages/shared/src/relay-failover.js";
import { hubStart, keepPcs, rememberedPresence, useRemembered } from "../../../packages/shared/src/hub-offline.js";
import type { BackupRelayKind } from "../../../packages/shared/src/relay-keys.js";

/** The backup relays' keys as this browser keeps them (from the PC's sealed `relays` message). */
interface StoredRelayKeys {
  from: string;
  keys: RelayKeys;
  at: number;
}

/**
 * The PC's cloud providers as this browser keeps them (from the PC's sealed `providers` message, only when the owner
 * allowed it). The list stays sealed to this browser's own non-extractable key (`env`); only who sent it and when are
 * plain.
 */
interface StoredProviders {
  from: string;
  at: number;
  env: SealedEnvelope;
}

/** The phone app's native part that keeps the PC's providers in secure storage, when this page runs inside the app. */
function appProviders(): ProvidersBridge | undefined {
  return (globalThis as unknown as { Capacitor?: { Plugins?: { KesherNotify?: ProvidersBridge } } }).Capacitor?.Plugins?.KesherNotify;
}

/** This browser's identity at the hub. */
interface Identity {
  deviceId: string;
  token: string;
  hubKey: string;
  privateKey: HubCryptoKey;
  publicKey: string;
  name: string;
}

/** A pairing this browser started and is waiting on. */
export interface PendingPair {
  code: string;
  fingerprint: string;
  expiresAt: number;
}

/** Where a task is. */
export type TaskStatus = "outbox" | "sent" | "waiting" | "waiting-run" | "deferred" | "running" | "done" | "partial" | "failed" | "blocked" | "cancelled";

/** One task this browser sent; kept only here. */
export interface PageTask {
  taskId: string;
  /** The last envelope sent for it (to match the hub's sent/refused answers). */
  envId?: string;
  title: string;
  spec: string;
  executor: HubExecutor;
  ifOffline: HubIfOffline;
  route: RouteDecision["route"];
  to: string | null;
  toName: string;
  createdAt: number;
  status: TaskStatus;
  /** The latest progress line, or the result text. */
  line?: string;
  link?: string;
  branch?: string;
  /** What happened, for the task's timeline. */
  history: Array<{ t: number; he: string; en: string }>;
  /**
   * A task of a PC's task inbox (Claude's `kesher-inbox` branch), reported by that PC: who wrote it, who runs it,
   * the PC, and its live agent run while it has one. Not sent from here, so it cannot be resent or cancelled here.
   */
  inbox?: InboxMeta;
  /** Where Google Drive has this task (drive-view.ts sets it on the rows it shows; never saved here). */
  drive?: DriveMark;
}

/** The timeline words for an inbox task's states. */
const INBOX_LABEL: Record<HubInboxTask["state"], { he: string; en: string }> = {
  waiting: { he: "ממתין", en: "Waiting" },
  "waiting-run": { he: "ממתין ל\"הפעל\"", en: "Waiting for Run" },
  deferred: { he: "נדחה: מכסה", en: "Deferred: quota" },
  running: { he: "רץ", en: "Running" },
  done: { he: "הסתיים", en: "Done" },
  partial: { he: "הסתיים חלקית", en: "Partly done" },
  failed: { he: "נכשל", en: "Failed" },
};

// IndexedDB: the page's one key-value store (kv.ts, shared with the service worker, which reads the device's key to
// answer from a notification).
export { get, put } from "./kv.js";

/**
 * A POST to this hub (same origin, so the browser sends `Origin` for the CSRF check).
 *
 * @param path - The API path.
 * @param body - The JSON body.
 * @param token - A device token, for the device routes.
 * @returns The status and the parsed answer.
 */
export async function post(path: string, body: unknown = {}, token?: string): Promise<{ status: number; data: Record<string, unknown> }> {
  const r = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return { status: r.status, data: ((await r.json().catch(() => ({}))) ?? {}) as Record<string, unknown> };
}

/** Why the hub refused, in words. */
const REFUSAL: Record<HubRefusal, { he: string; en: string }> = {
  "bad-frame": { he: "ההודעה לא תקינה", en: "The message was not valid" },
  "rate-limited": { he: "יותר מדי משימות בזמן קצר", en: "Too many tasks in a short time" },
  paused: { he: "המרכז מושהה", en: "The hub is paused" },
  "no-recipient": { he: "המכשיר כבר לא מחובר למרכז", en: "That device is no longer paired" },
  "not-accepting": { he: "המחשב לא מקבל משימות (הגדרות › ענן Kesher במחשב)", en: "That PC does not take tasks (Settings › Kesher Cloud on the PC)" },
  "too-big": { he: "המשימה ארוכה מדי", en: "The task is too long" },
  "cloud-off": { he: "המסלול ל-Claude בענן כבוי או לא מוגדר", en: "The Claude cloud path is off or not set up" },
  "cloud-failed": { he: "Claude בענן לא התחיל את המשימה", en: "Claude cloud did not start the task" },
  "not-allowed": { he: "לא מותר", en: "Not allowed" },
  "storage-limit": { he: "המחשב כבוי, והמרכז הגיע היום למגבלת האחסון של Cloudflare; נסה שוב כשהמחשב פועל או אחרי חצות UTC", en: "The PC is off and the hub reached Cloudflare's storage limit today; try again when the PC is on or after midnight UTC" },
};

/** The browser's device: identity, socket, presence and tasks. One per page. */
export class HubDevice {
  private ident?: Identity;
  /** The sealed commands to the Kesher Companion ("KesherAI is off — start it", companion.ts). */
  readonly companion = new CompanionDesk({ ident: () => this.ident, peer: () => this.presence.find((d) => d.kind === "companion"), send: (e) => this.sendEnv(e), changed: () => this.changed() });
  /** The PC keys last written for the service worker (see keepPcKeys). */
  private pcKeysText = "";
  private ws?: WebSocket;
  private retry = 0;
  private retryTimer?: number;
  private pingTimer?: number;
  private pollTimer?: number;
  private readonly replay = new ReplayGuard();
  private listeners = new Set<() => void>();
  /** The devices as the hub showed them on this page (PCs that appear, and phones). */
  private livePresence: HubPresence[] = [];
  /** The hub's socket has opened on this page (a later network blip waits the failover's 20 s). */
  private everOpen = false;
  /** The hub's live link is open (see {@link connected} for "can send now"). */
  private hubConnected = false;
  /** The failover between the hub and the backup relays (relay-failover.ts), and the relays' transports. */
  private readonly router = new RelayRouter();
  private transports: RelayTransport[] = [];
  private transportsKey = "";
  /** Each PC's channel on the backup relays, and back (a channel only carries its own pair's messages). */
  private channelOf = new Map<string, string>();
  private pcOf = new Map<string, string>();
  /** The paired PCs' public data kept from presence (kv `pcKeys`), for a page opened while the hub is down. */
  private keptPcKeys: PcKeys = {};
  private relayTimer?: number;
  private lastPath: RelayPath = "hub";
  paused = false;
  tasks: PageTask[] = [];
  pending?: PendingPair;
  error?: { he: string; en: string };
  /** Live agent runs of the PCs, by device and run (in memory; the hub keeps 7 days and the page catches up). */
  agents = new Map<string, AgentCard>();
  /** Actions sent from an agent card and not yet answered by a new state ("stop", "allow", "deny"), by card key. */
  agentActions = new Map<string, string>();
  /**
   * Names and notes sent from here (by card key): waiting for the PC (shown at once), saved (shown until the run's new
   * state comes, at most 15 seconds), or the PC's "no" in its words.
   */
  agentLabels = new Map<string, { commandId: string; label: AgentLabel; savedAt?: number; error?: string }>();
  /**
   * "Who does it" sent from here (by task or work-list item id): waiting for the PCs, then the answer; `ask` is the
   * PC's question before it stops a running task or runs a finished one again (in memory only).
   */
  assignActions = new Map<string, { commandId: string; to: AssignTo; pcs: string[]; left: number; result?: { ok: boolean; text: string; ask?: "running" | "finished" } }>();
  /**
   * What waits for the owner on each PC (its newest sealed snapshot; in memory, the PC sends it again when the page
   * connects), and the answers sent from here that the PC has not taken yet, by `<pc id>/<request id>`.
   */
  approvals = new Map<string, { items: HubApproval[]; at: number }>();
  approvalActions = new Map<string, string>();
  /** Answers and stops a PC did not carry out, in its words, by request id or run id; gone when sent again. */
  refused = new Map<string, string>();
  /**
   * Each PC's shared task board (its newest sealed snapshot, in memory; the PC sends it again when the page connects),
   * and the board commands sent from here by `<pc id>/<task id>`: waiting for the PC, then its answer.
   */
  boards = new Map<string, { items: HubBoardItem[]; doneTotal: number; rev: number; at: number }>();
  boardActions = new Map<string, { commandId: string; result?: { ok: boolean; text: string; at: number } }>();
  /** Each PC's providers and what is left of them (its newest sealed `quotas` snapshot, in memory; quotas.ts shows it). */
  quotas = new Map<string, { items: ProviderQuota[]; at: number }>();
  /** Each PC's last time-left snapshot (kept in memory only). */
  timeLeft = new Map<string, HubTimeLeft & { at: number }>();
  /** Each PC's agents' work list (its newest sealed `claude_work` snapshot, in memory; claude-work.ts shows it). */
  claudeWork = new Map<string, { sessions: HubClaudeSession[]; running: HubClaudeRunning[]; at: number }>();
  /** Run / Cancel sent for a task (by task id): waiting for the PC's answer, then its answer (in memory only). */
  taskActions = new Map<string, { action: HubCommandAction; commandId: string; left: number; at: number; result?: { ok: boolean; text: string } }>();
  private agentSeq = 0;
  private catchingUp = false;
  /** Called when another device wrote to Google Drive (its bare `sync` ping). */
  private syncListeners = new Set<() => void>();
  /** This page's own `sync` pings, at most one per 5 seconds (the last one held back, never lost). */
  private readonly syncPings = syncPinger(() => void this.sendFrame({ t: "sync" }), { setTimer: (cb, ms) => window.setTimeout(cb, ms), clearTimer: (t) => window.clearTimeout(t as number) });

  /** Loads the saved identity and tasks, and connects when paired. */
  async load(): Promise<void> {
    try {
      this.ident = await get<Identity>("device");
      // Saved by this or an older copy of the page: every field checked once (saved.ts).
      this.tasks = cleanSavedTasks(await get<unknown>("tasks"));
    } catch {
      // IndexedDB blocked (some private windows): the page still works for signing in and managing.
    }
    // An unpair whose wipe of the phone's secure storage failed is finished before anything else.
    await this.retryWipe();
    if (this.ident) {
      this.connect();
      this.keptPcKeys = (await get<PcKeys>("pcKeys").catch(() => undefined)) ?? {};
      void this.syncRelays();
      void this.handProvidersToApp();
    }
  }

  /**
   * Erases the PC's keys from the app's secure storage; the "wipe pending" flag (kv `wipePending`) stays until the app
   * confirmed, so a failed wipe is retried on the next page load. No app: nothing to wipe, the flag just goes.
   */
  private async retryWipe(): Promise<void> {
    if (!(await get<boolean>("wipePending").catch(() => undefined))) return;
    // Paired again since: the keys in the app now belong to the new pairing, so the old wipe must not run (flag dropped).
    if (this.ident) {
      await put("wipePending", undefined).catch(() => undefined);
      return;
    }
    const bridge = appProviders();
    if (!bridge || (await handToApp(bridge, undefined))) await put("wipePending", undefined).catch(() => undefined);
  }

  /**
   * Inside the phone app: opens the PC's providers kept on this browser (sealed to its own key) and hands them to the
   * app, which keeps them in the phone's secure storage (the Android Keystore). A plain browser has no app, so it
   * does nothing. Never logs a key.
   */
  private async handProvidersToApp(): Promise<void> {
    const bridge = appProviders();
    const id = this.ident;
    if (!bridge || !id) return;
    const kept = await get<StoredProviders>("providers").catch(() => undefined);
    const body = kept ? await openOwn(kept.env, id).catch(() => undefined) : undefined;
    await handToApp(bridge, body?.type === "providers" ? applyPcSnapshot(undefined, body.items, body.at).next : undefined, body?.type === "providers" ? body.at : (await get<number>("providersAt").catch(() => undefined)) || undefined);
  }

  /**
   * The devices to show and route to: the hub's live presence, or, while the hub cannot be reached (opened while it is
   * down, or failed over), the last known PCs kept on this browser (hub-offline.ts), on when a backup relay is healthy.
   */
  get presence(): HubPresence[] {
    return this.remembered ? rememberedPresence(this.keptPcKeys, this.transports.some((t) => t.health().healthy)) : this.livePresence;
  }

  /** Whether the device list is the last known one kept on this browser (the hub cannot be reached). */
  get remembered(): boolean {
    return !!this.ident && Object.keys(this.keptPcKeys).length > 0 && useRemembered(this.hubConnected, this.livePresence.length, this.router.hubDown());
  }

  /** Whether this browser is paired with the hub. */
  get paired(): boolean {
    return !!this.ident;
  }

  /** This browser's device id, when paired. */
  get id(): string | undefined {
    return this.ident?.deviceId;
  }

  /** This browser's device name, when paired. */
  get name(): string | undefined {
    return this.ident?.name;
  }

  /**
   * Calls back on every change (presence, tasks, connection).
   *
   * @param cb - The callback.
   * @returns A function that stops it.
   */
  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private changed(): void {
    for (const cb of this.listeners) cb();
  }

  /** Run taps that are in their 5-second undo window, and what each sends when it ends (nothing is sent before). */
  private readonly runUndo = new RunUndo();
  private readonly runSends = new Map<string, () => void>();
  private undoTimer?: number;

  /**
   * A tap on Run (or Start, or Run all): the button turns into "Starting in 5… Undo" and `send` runs only when the 5
   * seconds are over. A second tap while it counts changes nothing.
   *
   * @param key - The task id, the approval's request id, or {@link RUN_ALL_KEY}.
   * @param send - Sends the command (called once, after the window).
   */
  armRun(key: string, send: () => void): void {
    if (this.runUndo.left(key, Date.now()) === undefined) this.runSends.set(key, send);
    this.runUndo.arm(key, Date.now());
    this.tickUndo();
  }

  /** Undo: the window closes and nothing is sent. */
  undoRun(key: string): void {
    this.runUndo.cancel(key);
    this.runSends.delete(key);
    this.tickUndo();
  }

  /** The seconds "Starting in N…" shows for a key, or undefined when no window is open. */
  runCountdown(key: string): number | undefined {
    return this.runUndo.left(key, Date.now());
  }

  /** Sends what is due and redraws; ticks every 250 ms only while a window is open. */
  private tickUndo(): void {
    for (const k of this.runUndo.due(Date.now())) {
      const send = this.runSends.get(k);
      this.runSends.delete(k);
      send?.();
    }
    if (this.runUndo.active && this.undoTimer === undefined) this.undoTimer = window.setInterval(() => this.tickUndo(), 250);
    else if (!this.runUndo.active && this.undoTimer !== undefined) {
      window.clearInterval(this.undoTimer);
      this.undoTimer = undefined;
    }
    this.changed();
  }

  /** The tasks "Run all" would run: waiting for Run on a PC that is on, not already starting or sent. */
  runnableTasks(): PageTask[] {
    return this.tasks.filter((t) => this.canRun(t) && !this.runStarting(t) && !this.taskActions.get(t.taskId));
  }

  /**
   * Run all, after its undo window: sends Run for every task that waits for it. The PC runs the first and queues the
   * rest; after each it asks "Next in line — Start?", so nothing runs without its own Start.
   */
  async runAll(): Promise<void> {
    const all = this.runnableTasks();
    // A task whose own 5 seconds are still counting goes with this one: its window closes so it is not sent twice.
    for (const t of all) this.undoRun(t.taskId);
    // The first runs; the rest join the line (a second Run while one runs is refused by the PC).
    for (const [i, t] of all.entries()) await this.inboxCommand(t, i === 0 ? "inbox-run" : "inbox-queue");
  }

  /**
   * "Ask before the next task" for an executor, sent to every PC that is on (the PC keeps the setting and reports it
   * with each task).
   *
   * @param executor - Antigravity or the local model.
   * @param on - Ask (true) or start the next queued task by itself (false).
   */
  async setAskNext(executor: "antigravity" | "local", on: boolean): Promise<void> {
    const id = this.ident;
    if (!id || !this.connected) return;
    for (const pc of this.onlinePcs()) {
      const env = await sealMessage({ from: id.deviceId, to: pc.id, kind: "command" }, { type: "command", commandId: randomB64url(12), action: "inbox-asknext", taskId: executor, on, at: Date.now() }, id.privateKey, pc.publicKey);
      await this.sendEnv(env);
    }
  }

  /**
   * Calls back when another device wrote to the owner's Google Drive (pull now instead of at the next timer).
   *
   * @param cb - The callback.
   * @returns A function that stops it.
   */
  onSyncPing(cb: () => void): () => void {
    this.syncListeners.add(cb);
    return () => this.syncListeners.delete(cb);
  }

  /** Tells the owner's other devices that this page wrote to Google Drive (a bare ping; skipped while offline). */
  pingSync(): void {
    if (this.connected) this.syncPings.ping();
  }

  private async saveTasks(): Promise<void> {
    // The newest 200 are kept (older ones were finished long ago).
    this.tasks = this.tasks.slice(0, 200);
    await put("tasks", this.tasks).catch(() => undefined);
    this.changed();
  }

  // ---- pairing ----

  /**
   * Starts pairing this browser: a new key, a code to approve on a signed-in hub page, and polling until approved.
   *
   * @param name - The name for this browser in the device list.
   * @returns The code and the fingerprint to compare, or an error message.
   */
  async startPairing(name: string): Promise<PendingPair | { error: string }> {
    const keys = await generateHubKeys(false);
    const r = await post("/api/pair/start", { publicKey: keys.publicKey, kind: "phone", name: name.slice(0, HUB_LIMITS.nameChars) });
    if (r.status !== 200 || typeof r.data.code !== "string" || typeof r.data.pollSecret !== "string") return { error: typeof r.data.error === "string" ? r.data.error : "The hub did not start pairing." };
    const fingerprint = await keyFingerprint(keys.publicKey);
    this.pending = { code: r.data.code, fingerprint, expiresAt: Date.now() + Number(r.data.expiresIn ?? 300) * 1000 };
    const pollSecret = r.data.pollSecret;
    const tick = async (): Promise<void> => {
      if (!this.pending || Date.now() > this.pending.expiresAt) {
        this.pending = undefined;
        return this.changed();
      }
      const p = await post("/api/pair/poll", { pollSecret }).catch(() => undefined);
      if (p?.data.status === "paired" && typeof p.data.token === "string" && typeof p.data.deviceId === "string") {
        this.ident = { deviceId: p.data.deviceId, token: p.data.token, hubKey: typeof p.data.hubKey === "string" ? p.data.hubKey : "", privateKey: keys.privateKey, publicKey: keys.publicKey, name };
        await put("device", this.ident).catch(() => undefined);
        this.pending = undefined;
        this.changed();
        return this.connect();
      }
      if (p && p.status >= 400 && p.status !== 429) {
        this.pending = undefined;
        return this.changed();
      }
      this.pollTimer = window.setTimeout(() => void tick(), 3000);
    };
    void tick();
    this.changed();
    return this.pending;
  }

  /** Stops waiting on a pairing. */
  cancelPairing(): void {
    clearTimeout(this.pollTimer);
    this.pending = undefined;
    this.changed();
  }

  /**
   * POSTs to a device route with this browser's token (push subscription).
   *
   * @param path - The route.
   * @param body - The JSON body.
   * @returns The answer, or undefined when not paired or offline.
   */
  async postAsDevice(path: string, body: unknown): Promise<{ status: number; data: Record<string, unknown> } | undefined> {
    return this.ident ? post(path, body, this.ident.token).catch(() => undefined) : undefined;
  }

  /** Forgets this browser's key, token, tasks and notifications (the hub page's "forget this browser"). */
  async forget(): Promise<void> {
    await dropLocalPush();
    this.stop();
    // Before anything is cleared: if the wipe below fails, the next page load finishes it (retryWipe).
    await put("wipePending", true).catch(() => undefined);
    this.ident = undefined;
    this.livePresence = [];
    this.keptPcKeys = {};
    this.tasks = [];
    this.agents.clear();
    this.agentSeq = 0;
    await put("device", undefined).catch(() => undefined);
    await put("tasks", undefined).catch(() => undefined);
    await put("pcKeys", undefined).catch(() => undefined);
    // The backup relays' keys go too (a revoked or forgotten browser keeps nothing of the pairing), and they close.
    await put("relays", undefined).catch(() => undefined);
    await put("providers", undefined).catch(() => undefined);
    await put("providersAt", undefined).catch(() => undefined);
    await put("providersPin", undefined).catch(() => undefined);
    // Unpaired: the keys leave the phone's secure storage too (retried at the next load when it fails).
    await this.retryWipe();
    void this.syncRelays();
    this.pcKeysText = "";
    this.changed();
  }

  /** Whether this browser can send now: the hub's live link, or a healthy backup relay. */
  get connected(): boolean {
    return this.hubConnected || this.transports.some((t) => t.health().healthy);
  }

  /** Where this browser's sealed messages go now: the hub, Ably or Supabase (relay-failover.ts). */
  get relayPath(): RelayPath {
    return this.relayOrder()[0] ?? "hub";
  }

  /** Whether any backup relay is set up on this browser (its keys came sealed from the PC). */
  get hasRelays(): boolean {
    return this.transports.length > 0;
  }

  // ---- backup relays (relay-transport.ts, relay-failover.ts) ----

  /** A paired PC's public key: from presence, or kept from it (a page opened while the hub is down). */
  private pcKey(id: string): string | undefined {
    return this.presence.find((d) => d.id === id)?.publicKey ?? this.keptPcKeys[id]?.publicKey;
  }

  /** This month's messages per backup relay (in this browser's storage). */
  private relayUse(): Partial<RelayUse> | undefined {
    try {
      return JSON.parse(localStorage.getItem("kh-relay-use") || "null") as Partial<RelayUse> | undefined;
    } catch {
      return undefined;
    }
  }

  private countRelay(kind: BackupRelayKind, n: number): void {
    try {
      localStorage.setItem("kh-relay-use", JSON.stringify(countUse(this.relayUse(), kind, n, Date.now())));
    } catch {
      /* storage off: not counted */
    }
  }

  private relayOrder(): RelayPath[] {
    return this.router.order(this.transports.map((t) => ({ kind: t.kind, healthy: t.health().healthy })), this.relayUse());
  }

  /**
   * Brings the backup relays in line with the keys the PC sent and the paired PCs: makes (or closes) the transports
   * when the keys change, and listens on each PC's channel. While on, a 5-second check re-renders when the path
   * changes and sends the outbox once a relay can carry it.
   */
  private async syncRelays(): Promise<void> {
    const id = this.ident;
    const stored = id ? await get<StoredRelayKeys>("relays").catch(() => undefined) : undefined;
    const keys = stored?.keys ?? {};
    const key = id && (keys.ably || keys.supabase) ? JSON.stringify(keys) : "";
    if (key !== this.transportsKey) {
      for (const t of this.transports) t.close();
      this.transports = [];
      this.transportsKey = key;
      window.clearInterval(this.relayTimer);
      if (key) {
        this.transports = makeTransports(keys, { openSocket: (url) => new WebSocket(url) as unknown as RelaySocket, fetch: (u, i) => fetch(u, i) });
        for (const t of this.transports) t.onEnvelope((env, channel) => void this.fromRelay(t.kind, env, channel));
        this.relayTimer = window.setInterval(() => {
          const path = this.relayPath;
          if (path === this.lastPath) return;
          this.lastPath = path;
          if (path !== "hub") void this.flushOutbox();
          this.changed();
        }, 5000);
      }
    }
    if (!id || !key) return;
    const pcs = new Map<string, string>(Object.entries(this.keptPcKeys).map(([pc, k]) => [pc, k.publicKey]));
    for (const d of this.presence) if (d.kind === "pc") pcs.set(d.id, d.publicKey);
    const channelOf = new Map<string, string>();
    for (const [pc, pub] of pcs) channelOf.set(pc, this.channelOf.get(pc) ?? (await pairChannel(id.privateKey, pub).catch(() => "")));
    for (const [pc, ch] of channelOf) if (!ch) channelOf.delete(pc);
    this.channelOf = channelOf;
    this.pcOf = new Map([...channelOf].map(([pc, ch]) => [ch, pc]));
    for (const t of this.transports) {
      t.setChannels([...channelOf.values()]);
      t.connect();
    }
  }

  /** An envelope from a backup relay: only one for this browser, from the PC its channel belongs to. */
  private async fromRelay(kind: BackupRelayKind, env: SealedEnvelope, channel: string): Promise<void> {
    if (env.to !== this.ident?.deviceId || this.pcOf.get(channel) !== env.from) return;
    this.countRelay(kind, 1);
    await this.onDeliver(env, false);
    this.changed();
  }

  /**
   * Sends one sealed envelope on the best path now: the hub's live link, or a backup relay (the next one when a
   * publish fails).
   *
   * @param env - The envelope.
   * @returns The path it went on, or undefined when nothing took it.
   */
  private async sendEnv(env: SealedEnvelope): Promise<RelayPath | undefined> {
    for (const path of this.relayOrder()) {
      if (path === "hub") {
        if (this.sendFrame({ t: "send", env })) return "hub";
        continue;
      }
      const t = this.transports.find((x) => x.kind === path);
      const channel = this.channelOf.get(env.to);
      if (t && channel && (await t.publish(channel, env))) {
        this.countRelay(path, 2);
        return path;
      }
    }
    return undefined;
  }

  // ---- the socket ----

  private stop(): void {
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    this.syncPings.cancel();
    this.ws?.close();
    this.ws = undefined;
    this.hubConnected = false;
    this.router.hubClosed();
  }

  /** Connects (a one-use ticket, then the socket); reconnects with backoff. */
  connect(): void {
    if (!this.ident || this.ws) return;
    void (async () => {
      const id = this.ident!;
      const t = await post("/api/ticket", {}, id.token).catch(() => undefined);
      const start = hubStart(t?.status, t?.data.error, this.everOpen);
      if (start === "revoked") {
        // Revoked at the hub: this browser is no longer a device.
        this.error = { he: "הדפדפן הזה נותק מהמרכז", en: "This browser was disconnected from the hub" };
        return void this.forget();
      }
      if (start !== "ok" || !t || typeof t.data.ticket !== "string") {
        // The daily storage limit, a Cloudflare 1101 (the Worker threw), Cloudflare's own 5xx, or no answer at the
        // start (Cloudflare down): the backup relays take over now, and the page shows the last known devices.
        if (start === "storage" || start === "down") {
          this.router.hubFailed();
          this.changed();
          void this.flushOutbox();
        }
        this.paused = start === "paused";
        return this.later();
      }
      if (t.data.rotateDue === true) {
        const r = await post("/api/rotate", {}, id.token).catch(() => undefined);
        if (r?.status === 200 && typeof r.data.token === "string") {
          id.token = r.data.token;
          await put("device", id).catch(() => undefined);
        }
      }
      const ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws/device?ticket=${encodeURIComponent(t.data.ticket)}`);
      this.ws = ws;
      ws.onopen = () => {
        this.retry = 0;
        this.everOpen = true;
        this.router.hubOpen();
        ws.send(JSON.stringify({ t: "hello", version: "hub-page", platform: "web", busy: false, optIn: DEFAULT_OPT_IN, agents: [] }));
        // Pings are answered by the hub without waking it (free while idle).
        this.pingTimer = window.setInterval(() => ws.readyState === WebSocket.OPEN && ws.send('{"t":"ping"}'), 30_000);
      };
      ws.onmessage = (e) => {
        this.router.hubHeard();
        void this.onFrame(String(e.data));
      };
      ws.onclose = () => {
        clearInterval(this.pingTimer);
        this.ws = undefined;
        this.hubConnected = false;
        this.router.hubClosed();
        this.changed();
        this.later();
      };
    })();
  }

  private later(): void {
    if (!this.ident) return;
    const base = Math.min(120_000, 1000 * 2 ** this.retry++);
    this.retryTimer = window.setTimeout(() => this.connect(), base / 2 + Math.random() * (base / 2));
  }

  private sendFrame(frame: unknown): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(frame));
    return true;
  }

  private async onFrame(text: string): Promise<void> {
    let f: HubFrame | { t: "pong" };
    try {
      f = JSON.parse(text) as HubFrame;
    } catch {
      return;
    }
    switch (f.t) {
      case "welcome":
        this.hubConnected = true;
        this.paused = f.paused;
        this.livePresence = cleanPresenceList(f.presence);
        void this.keepPcKeys();
        rememberDirect(this.livePresence);
        void this.syncRelays();
        if (this.ident && f.hubKey && f.hubKey !== this.ident.hubKey) {
          this.ident.hubKey = f.hubKey;
          await put("device", this.ident).catch(() => undefined);
        }
        this.changed();
        void this.catchUpAgents();
        return this.flushOutbox();
      case "presence":
        this.livePresence = cleanPresenceList(f.presence);
        void this.keepPcKeys();
        rememberDirect(this.livePresence);
        void this.syncRelays();
        return this.changed();
      case "pause":
        this.paused = f.paused;
        return this.changed();
      case "sync":
        for (const cb of this.syncListeners) cb();
        return;
      case "revoked":
        this.error = { he: "הדפדפן הזה נותק מהמרכז", en: "This browser was disconnected from the hub" };
        return this.forget();
      case "sent":
        return this.mark(f.id, (task) => {
          task.status = f.queued ? "waiting" : task.route === "claude-cloud" ? "running" : "sent";
          task.history.push(f.queued ? { t: Date.now(), he: "ממתין במרכז עד שהמחשב יידלק", en: "Waiting at the hub until the PC is on" } : { t: Date.now(), he: "נמסר", en: "Delivered" });
        });
      case "refused": {
        if (!f.id) return;
        const why = REFUSAL[f.code] ?? REFUSAL["not-allowed"];
        return this.mark(f.id, (task) => {
          task.status = "failed";
          task.line = why[document.documentElement.lang === "en" ? "en" : "he"];
          task.history.push({ t: Date.now(), ...why });
        });
      }
      case "deliver":
        return this.onDeliver(f.env);
      default:
        return;
    }
  }

  private async mark(envId: string, change: (t: PageTask) => void): Promise<void> {
    const task = this.tasks.find((t) => t.envId === envId);
    if (!task) return;
    change(task);
    await this.saveTasks();
  }

  /**
   * Fetches the agent activity kept for this browser since the last one it has (after a reconnect, like SSE's
   * `Last-Event-ID`), a page of 500 at a time.
   */
  private async catchUpAgents(): Promise<void> {
    const id = this.ident;
    if (!id || this.catchingUp) return;
    this.catchingUp = true;
    try {
      for (let page = 0; page < 10; page++) {
        const r = await fetch(`/api/agents?since=${this.agentSeq}`, { credentials: "same-origin", headers: { authorization: `Bearer ${id.token}` } }).catch(() => undefined);
        if (!r?.ok) return;
        const data = (await r.json().catch(() => ({}))) as { envs?: SealedEnvelope[]; more?: boolean };
        for (const env of Array.isArray(data.envs) ? data.envs : []) await this.onAgentEvent(env, false);
        this.changed();
        if (!data.more) return;
      }
    } finally {
      this.catchingUp = false;
    }
  }

  /** One sealed activity batch (live or caught up): opened with its PC's key and applied to its card. */
  private async onAgentEvent(env: SealedEnvelope, live: boolean): Promise<void> {
    const id = this.ident;
    const senderKey = this.pcKey(env.from);
    if (!id || !senderKey) return;
    let body;
    try {
      body = await openEnvelope(env, id.privateKey, senderKey);
    } catch {
      return; // Tampered or not for us: ignored (activity is never acked; the hub keeps only a short ring).
    }
    if (body.type !== "agent_event" || body.runId !== env.run) return;
    const seq = typeof env.seq === "number" ? env.seq : 0;
    this.agentSeq = Math.max(this.agentSeq, seq);
    const card = applyAgentBatch(this.agents, env.from, body, typeof env.at === "number" ? env.at : Date.now(), seq);
    // A new state answers a pending Stop or Approve: the card shows the PC's word again.
    if (body.events.length) this.agentActions.delete(`${card.deviceId}/${card.runId}`);
    const sent = this.agentLabels.get(`${card.deviceId}/${card.runId}`);
    if (sent?.savedAt && sameLabel(card.state, sent.label)) this.agentLabels.delete(`${card.deviceId}/${card.runId}`);
    if (live) this.changed();
  }

  /**
   * Stops an agent run on its PC (a sealed `cancel`; the PC stops it like its own Stop button).
   *
   * @param c - The card.
   * @returns Whether it was sent.
   */
  async stopAgent(c: AgentCard): Promise<boolean> {
    return this.sendToAgent(c, "cancel", { type: "cancel", taskId: c.runId, at: Date.now() }, "stop");
  }

  /**
   * Answers what a waiting run asks (a helper's question, a step's approval, Antigravity's Run): the existing sealed
   * `approval_answer`, which the PC accepts only from a paired phone.
   *
   * @param c - The card (its state says what it waits for).
   * @param decision - Allow (Run, Approve, Yes) or deny.
   * @returns Whether it was sent.
   */
  async answerAgent(c: AgentCard, decision: "allow" | "deny"): Promise<boolean> {
    const w = c.state.waiting;
    if (!w) return false;
    return this.sendToAgent(c, "approval_answer", { type: "approval_answer", requestId: w.requestId, conversationId: w.conversationId, decision, at: Date.now() }, decision);
  }

  /**
   * Renames a run and sets its note on its PC: a sealed `agent-label` command, which the PC takes only from the
   * owner's paired phone or hub page; the PC keeps it and sends the run's state again.
   *
   * @param c - The card.
   * @param label - The new name and note (empty fields clear them).
   * @returns Whether it was sent.
   */
  async labelAgent(c: AgentCard, label: AgentLabel): Promise<boolean> {
    const id = this.ident;
    const pc = this.presence.find((d) => d.id === c.deviceId);
    if (!id || !pc?.online || !this.connected) return false;
    const commandId = randomB64url(12);
    const clean = { ...(label.name?.trim() ? { name: label.name.trim() } : {}), ...(label.note?.trim() ? { note: label.note.trim() } : {}) };
    const env = await sealMessage({ from: id.deviceId, to: pc.id, kind: "command" }, { type: "command", commandId, action: "agent-label", taskId: c.runId, label: clean, at: Date.now() }, id.privateKey, pc.publicKey);
    if (!(await this.sendEnv(env))) return false;
    this.agentLabels.set(`${c.deviceId}/${c.runId}`, { commandId, label: clean });
    this.changed();
    return true;
  }

  /**
   * The name and note to show for a run: one sent from here and not yet answered or just saved, else the PC's.
   *
   * @param c - The card.
   * @returns The label, and whether it waits for the PC or the PC refused it.
   */
  shownLabel(c: AgentCard): { label: AgentLabel; pending?: boolean; error?: string } {
    const sent = this.agentLabels.get(`${c.deviceId}/${c.runId}`);
    const pc = { ...(c.state.name ? { name: c.state.name } : {}), ...(c.state.note ? { note: c.state.note } : {}) };
    if (!sent) return { label: pc };
    if (sent.error) return { label: pc, error: sent.error };
    if (sent.savedAt && Date.now() - sent.savedAt > 15_000) return { label: pc };
    return { label: sent.label, pending: !sent.savedAt };
  }

  private async sendToAgent(c: AgentCard, kind: "cancel" | "approval_answer", body: Parameters<typeof sealMessage>[1], action: string): Promise<boolean> {
    const id = this.ident;
    const pc = this.presence.find((d) => d.id === c.deviceId);
    if (!id || !pc?.online || !this.connected) return false;
    const env = await sealMessage({ from: id.deviceId, to: pc.id, kind }, body, id.privateKey, pc.publicKey);
    if (!(await this.sendEnv(env))) return false;
    this.refused.delete(c.runId);
    if (c.state.waiting) this.refused.delete(c.state.waiting.requestId);
    this.agentActions.set(`${c.deviceId}/${c.runId}`, action);
    this.changed();
    return true;
  }

  /**
   * The PC's cloud providers (sealed to this browser, so the hub never saw a key): kept in this browser's IndexedDB
   * (kv `providers`, sealed to this browser's own key), the newest wins; an empty list forgets them. Only a PC may send them. Inside the phone app they are also
   * handed to the app's secure storage, which its chat reads (phone-providers.ts).
   *
   * @param from - The PC (its envelope opened with its key).
   * @param items - The checked providers.
   * @param at - When the PC sent them (ms).
   */
  private onProviders(from: string, items: HubProvider[], at: number): Promise<void> {
    // One at a time: two messages in flight must not both pass the `at` check and then write the older one last.
    const run = this.providersQueue.then(() => this.onProvidersNow(from, items, at));
    this.providersQueue = run.catch(() => undefined);
    return run;
  }

  /** Tail of the onProviders chain. */
  private providersQueue: Promise<void> = Promise.resolve();

  private async onProvidersNow(from: string, items: HubProvider[], at: number): Promise<void> {
    const sender = this.presence.find((d) => d.id === from);
    if (sender ? sender.kind !== "pc" : !this.keptPcKeys[from]) return;
    // Only the PC pinned at the first providers message (its id and public key) may send or wipe; presence is hub-supplied,
    // so a different key under the same id, or another PC, is ignored (no wipe either).
    const key = this.pcKey(from);
    const pin = await get<{ from: string; publicKey: string }>("providersPin").catch(() => undefined);
    if (pin ? pin.from !== from || pin.publicKey !== key : !key) return;
    // The newest `at` ever accepted is kept even after a wipe (the empty list too), so an old sealed message replayed later is refused.
    const last = (await get<number>("providersAt").catch(() => undefined)) ?? 0;
    if (typeof at !== "number" || !Number.isFinite(at) || at <= last) return;
    // A time far ahead of this phone's clock would become the tombstone and lock every later snapshot out: refused.
    // (Unpairing and pairing again clears providersAt, so a wrong pin is recoverable that way.)
    if (at > Date.now() + 86_400_000) return;
    const old = await get<StoredProviders>("providers").catch(() => undefined);
    if (old && old.at > at) return;
    const id = this.ident;
    // Sealed to this browser's own key (the one that never leaves it), so a copy of the browser profile alone has no keys.
    const kept = items.length && id ? await sealToSelf(id.deviceId, "providers", { type: "providers", items, at }, id).catch(() => undefined) : undefined;
    if (items.length && !kept) return;
    if (!pin && key) await put("providersPin", { from, publicKey: key }).catch(() => undefined);
    await put("providersAt", at).catch(() => undefined);
    await put("providers", kept ? ({ from, at, env: kept } satisfies StoredProviders) : undefined).catch(() => undefined);
    // The app (when this page runs in it) keeps them in secure storage, or erases them on the empty list (the time stays as its tombstone).
    const next = applyPcSnapshot(undefined, items, at).next;
    await handToApp(appProviders(), next, at);
    this.changed();
  }

  /**
   * The backup relays' keys from a paired PC (sealed to this browser, so the hub never saw them): kept in this
   * browser's IndexedDB (kv `relays`), the newest wins; empty keys forget them. Only a PC may send them.
   *
   * @param from - The PC (its envelope opened with its key).
   * @param keys - The checked keys.
   * @param at - When the PC sent them (ms).
   */
  private async onRelayKeys(from: string, keys: RelayKeys, at: number): Promise<void> {
    const sender = this.presence.find((d) => d.id === from);
    if (sender ? sender.kind !== "pc" : !this.keptPcKeys[from]) return;
    const old = await get<StoredRelayKeys>("relays").catch(() => undefined);
    if (old && old.at > at) return;
    await put("relays", { from, keys, at } satisfies StoredRelayKeys).catch(() => undefined);
    await this.syncRelays();
    this.changed();
  }

  /**
   * Keeps the paired PCs' public keys, names and opt-ins (kv `pcKeys`, public data only): for the service worker, so a
   * notification's ask can be opened and answered with the page closed, and for the last known device list when the
   * page opens while the hub is down. Written only on change.
   */
  private async keepPcKeys(): Promise<void> {
    const keys: PcKeys = keepPcs(this.livePresence);
    const text = JSON.stringify(keys);
    if (text === this.pcKeysText) return;
    this.pcKeysText = text;
    this.keptPcKeys = keys;
    await put("pcKeys", keys).catch(() => undefined);
  }

  /** A sealed message for this browser: a PC's progress or result, or the hub's "Claude cloud started". */
  private async onDeliver(env: SealedEnvelope, fromHub = true): Promise<void> {
    const id = this.ident;
    if (!id) return;
    if (env.kind === "agent_event") return this.onAgentEvent(env, true);
    const senderKey = env.from === "hub" ? id.hubKey : this.pcKey(env.from);
    if (!senderKey) return; // A sender not in presence (yet): it comes again on the next connect.
    let body;
    try {
      body = await openEnvelope(env, id.privateKey, senderKey);
    } catch {
      // Tampered or not for us: dropped (acked when the hub sent it, so it does not come again).
      return void (fromHub && this.sendFrame({ t: "ack", id: env.id }));
    }
    if (fromHub) this.sendFrame({ t: "ack", id: env.id });
    // A PC before the approvals snapshot sent single requests: the snapshot replaced them, so they are dropped.
    if (body.type === "approval_request") return;
    if (!this.replay.first(env.id, env.ttl)) return;
    if (body.type === "approvals") return this.onApprovals(env.from, body.items, body.at);
    if (body.type === "board") return this.onBoard(env.from, body.items, body.doneTotal, body.rev, body.at);
    if (body.type === "quotas") return this.onQuotas(env.from, body.items, body.at);
    if (body.type === "time_left") return this.onTimeLeft(env.from, { rollup: body.rollup, ...(body.plan ? { plan: body.plan } : {}), at: body.at });
    if (body.type === "claude_work") return this.onClaudeWork(env.from, body.sessions, body.running ?? [], body.at);
    if (body.type === "taskchat_answer") return void (env.from && this.chatListener?.(env.from, body));
    if (body.type === "taskchat_partial") return void (env.from && this.chatPartialListener?.(env.from, body));
    if (body.type === "companion_result") return this.companion.onResult(body);
    if (body.type === "command_result") return this.onCommandResult(body.commandId, body.taskId, body.ok, body.text, body.ask);
    if (body.type === "inbox_task") return this.onInboxTask(env.from, body);
    if (body.type === "relays") return this.onRelayKeys(env.from, body.keys, body.at);
    if (body.type === "providers") return this.onProviders(env.from, body.items, body.at);
    const task = "taskId" in body ? this.tasks.find((t) => t.taskId === body.taskId && !t.inbox) : undefined;
    if (!task) return;
    const now = Date.now();
    if (body.type === "progress") {
      task.status = "running";
      task.line = body.line;
    } else if (body.type === "result") {
      task.status = body.status;
      task.line = body.text;
      if (body.link) task.link = body.link;
      if (body.branch) task.branch = body.branch;
      task.history.push({ t: now, he: { done: "הסתיים", failed: "נכשל", blocked: "נתקע", cancelled: "בוטל" }[body.status], en: { done: "Done", failed: "Failed", blocked: "Blocked", cancelled: "Cancelled" }[body.status] });
    } else if (body.type === "cloud_started") {
      if (body.error) {
        task.status = "failed";
        task.line = body.error;
        task.history.push({ t: now, he: "Claude בענן לא התחיל", en: "Claude cloud did not start" });
      } else {
        task.status = "running";
        if (body.sessionUrl) task.link = body.sessionUrl;
        task.history.push({ t: now, he: "התחיל ב-Claude בענן", en: "Started in Claude cloud" });
      }
    }
    await this.saveTasks();
  }

  /** A PC's agents' work list: replaces the last one (an older one that arrives late is ignored). */
  private onClaudeWork(from: string, sessions: HubClaudeSession[], running: HubClaudeRunning[], at: number): void {
    const last = this.claudeWork.get(from);
    if (last && last.at > at) return;
    this.claudeWork.set(from, { sessions, running, at });
    this.changed();
  }

  /** A PC's quotas snapshot: replaces the last one (an older one that arrives late is ignored). */
  private onQuotas(from: string, items: ProviderQuota[], at: number): void {
    const last = this.quotas.get(from);
    if (last && last.at > at) return;
    this.quotas.set(from, { items, at });
    this.changed();
  }

  private onTimeLeft(from: string, snap: HubTimeLeft & { at: number }): void {
    const last = this.timeLeft.get(from);
    if (last && last.at > snap.at) return;
    this.timeLeft.set(from, snap);
    this.changed();
  }

  /** A PC's board snapshot: replaces the last one (an older one that arrives late is ignored). */
  private onBoard(from: string, items: HubBoardItem[], doneTotal: number, rev: number, at: number): void {
    const last = this.boards.get(from);
    if (last && last.at > at) return;
    this.boards.set(from, { items, doneTotal, rev, at });
    this.changed();
  }

  /**
   * Reopen, a higher priority, "for self-work" or a note on a board task: a sealed `command` to that PC, which applies
   * it through the board's own rules as it does for the same buttons on its screen.
   *
   * @param pc - The PC whose board it is (on).
   * @param taskId - The board task's id.
   * @param board - What to do.
   * @returns Whether it was sent.
   */
  async boardCommand(pc: HubPresence, taskId: string, board: HubBoardCommand): Promise<boolean> {
    const id = this.ident;
    if (!id || !this.connected || !pc.online) return false;
    const commandId = randomB64url(12);
    const env = await sealMessage({ from: id.deviceId, to: pc.id, kind: "command" }, { type: "command", commandId, action: "board", taskId, board, at: Date.now() }, id.privateKey, pc.publicKey);
    if (!(await this.sendEnv(env))) return false;
    this.boardActions.set(`${pc.id}/${taskId}`, { commandId });
    this.changed();
    return true;
  }

  /** The Task chat's listener (task-chat.ts): gets each sealed `taskchat_answer` and the PC it came from. */
  chatListener?: (pcId: string, a: TaskChatAnswer) => void;
  /** The Task chat's listener for the reply so far while the PC's model writes (sealed `taskchat_partial`, live only). */
  chatPartialListener?: (pcId: string, p: TaskChatPartial) => void;

  /**
   * Seals one Task chat message to a PC and sends it (the hub relays ciphertext only).
   *
   * @param pc - The PC (on).
   * @param body - The `taskchat` body.
   * @returns Whether it was sent.
   */
  async sendTaskChat(pc: HubPresence, body: Extract<SealedBody, { type: "taskchat" }>): Promise<boolean> {
    const id = this.ident;
    if (!id || !this.connected || !pc.online) return false;
    const env = await sealMessage({ from: id.deviceId, to: pc.id, kind: "taskchat", ttl: 300 }, body, id.privateKey, pc.publicKey);
    return (await this.sendEnv(env)) !== undefined;
  }

  /** A PC's approvals snapshot: replaces the last one (an older one that arrives late is ignored). */
  private onApprovals(from: string, items: HubApproval[], at: number): void {
    const last = this.approvals.get(from);
    if (last && last.at > at) return;
    this.approvals.set(from, { items, at });
    // An answer sent from here is settled once its request has left the PC's list.
    for (const key of [...this.approvalActions.keys()]) if (key.startsWith(`${from}/`) && !items.some((a) => `${from}/${a.requestId}` === key)) this.approvalActions.delete(key);
    this.changed();
  }

  /**
   * Whether a task waits for the owner's Run on a PC (an Antigravity task of a PC's inbox, or one in Google Drive that a
   * PC will queue), and a PC that could take the press is on.
   *
   * @param t - The task.
   * @returns True when Run / Cancel can be offered.
   */
  canRun(t: PageTask): boolean {
    const waits = t.inbox ? t.status === "waiting-run" : !!t.drive?.only && t.executor === "pc-antigravity" && t.status === "waiting";
    return waits && this.connected && this.commandTargets(t).length > 0;
  }

  /**
   * Whether a task's Run was just tapped and the PC has not reported it yet: its card shows "Starting…" (no Run, so
   * it cannot be sent twice) until the task is running, queued or failed, the PC refuses it, or 60 s pass.
   *
   * @param t - The task.
   * @returns True while "Starting…" is shown.
   */
  runStarting(t: PageTask): boolean {
    const a = this.taskActions.get(t.taskId);
    return !!a && a.action === "inbox-run" && runStarting(a.at, this.canRun(t), Date.now(), a.result?.ok === false, a.result?.ok === true);
  }

  /** The PCs that are on (a work-list item is sent to one of them). */
  onlinePcs(): HubPresence[] {
    return this.presence.filter((d) => d.kind === "pc" && d.online);
  }

  /**
   * The PCs a task's "Who does it" goes to: its inbox's PC, or (a Drive task) every PC that is on.
   *
   * @param t - The task.
   * @returns The PCs.
   */
  assignTargets(t: PageTask): HubPresence[] {
    return this.commandTargets(t);
  }

  /**
   * "Who does it": a sealed `assign` command to the PCs (each checks it came from the owner's paired phone or hub
   * page). Only the PC that has the task acts; the others answer no.
   *
   * @param taskId - The inbox task id, its Drive record id, or a work-list item's record id.
   * @param pcs - The PCs to send it to.
   * @param to - Who does it now.
   * @param confirm - The user's yes to the PC's question (stop a running task, run a finished one again).
   * @param model - Only picks the model of an Antigravity task (a name the PC sent, "" = the default for its kind).
   * @returns Whether it was sent.
   */
  async assign(taskId: string, pcs: HubPresence[], to: AssignTo, confirm = false, model?: string): Promise<boolean> {
    const id = this.ident;
    if (!id || !this.connected || !pcs.length) return false;
    const commandId = randomB64url(12);
    let sent = 0;
    for (const pc of pcs) {
      const env = await sealMessage({ from: id.deviceId, to: pc.id, kind: "command" }, { type: "command", commandId, action: "assign", taskId, to, ...(confirm ? { confirm: true } : {}), ...(model !== undefined ? { model } : {}), at: Date.now() }, id.privateKey, pc.publicKey);
      if (await this.sendEnv(env)) sent++;
    }
    if (sent) this.assignActions.set(taskId, { commandId, to, pcs: pcs.map((p) => p.id), left: sent });
    this.changed();
    return sent > 0;
  }

  /** The PCs a command for a task goes to: its inbox's PC, or (a Drive task) every PC that is on. */
  private commandTargets(t: PageTask): HubPresence[] {
    return this.presence.filter((d) => d.kind === "pc" && d.online && (!t.inbox || d.id === t.inbox.deviceId));
  }

  /**
   * Run or Cancel for a task that waits for Run: a sealed `command` to its PC (a Drive task: to each PC that is on;
   * only the one that queued it acts). The PC checks it came from the owner's paired phone or hub page, then runs it
   * as its own Run button does (one press, one run) or skips it.
   *
   * @param t - The task.
   * @param action - Run or Cancel.
   * @returns Whether it was sent.
   */
  async inboxCommand(t: PageTask, action: HubCommandAction): Promise<boolean> {
    const id = this.ident;
    const to = this.commandTargets(t);
    if (!id || !this.connected || !to.length) return false;
    const commandId = randomB64url(12);
    let sent = 0;
    for (const pc of to) {
      const env = await sealMessage({ from: id.deviceId, to: pc.id, kind: "command" }, { type: "command", commandId, action, taskId: t.taskId, at: Date.now() }, id.privateKey, pc.publicKey);
      if (await this.sendEnv(env)) sent++;
    }
    if (sent) {
      this.taskActions.set(t.taskId, { action, commandId, left: sent, at: Date.now() });
      // "Starting…" ends by itself after RUN_STARTING_MS even when no report comes: draw the card again then.
      if (action === "inbox-run") setTimeout(() => this.changed(), RUN_STARTING_MS + 200);
    }
    this.changed();
    return sent > 0;
  }

  /**
   * A PC's answer to Run / Cancel, shown on the task. A Drive task's command went to every PC that is on: the one that
   * acted answers yes; a "no" is shown only when every PC said no (the last one's words).
   */
  private onCommandResult(commandId: string, taskId: string, ok: boolean, text: string, ask?: "running" | "finished"): void {
    if (!ok && this.onRefusedAnswer(commandId, text)) return;
    for (const sent of this.boardActions.values()) {
      if (sent.commandId !== commandId) continue;
      sent.result = { ok, text, at: Date.now() };
      return this.changed();
    }
    const as = this.assignActions.get(taskId);
    if (as && as.commandId === commandId && !as.result?.ok && !as.result?.ask) {
      as.left--;
      // Sent to several PCs: a "no" shows only when every PC said no; the one that has it answers yes or asks.
      if (!ok && !ask && as.left > 0) return;
      as.result = { ok, text, ...(ask ? { ask } : {}) };
      return this.changed();
    }
    for (const sent of this.agentLabels.values()) {
      if (sent.commandId !== commandId) continue;
      if (ok) sent.savedAt = Date.now();
      else sent.error = text || "It did not work.";
      return this.changed();
    }
    const a = this.taskActions.get(taskId);
    if (!a || a.commandId !== commandId || a.result?.ok) return;
    a.left--;
    if (!ok && a.left > 0) return;
    a.result = { ok, text };
    this.changed();
  }

  /** A PC's no to an approval answer or a stop (named by its request or run): it may be pressed again. */
  private onRefusedAnswer(id: string, text: string): boolean {
    let found = false;
    for (const key of this.approvalActions.keys()) if (key.endsWith(`/${id}`)) found = this.approvalActions.delete(key);
    for (const c of this.agents.values()) if ((c.runId === id || c.state.waiting?.requestId === id) && this.agentActions.delete(`${c.deviceId}/${c.runId}`)) found = true;
    if (!found) return false;
    this.refused.set(id, text);
    this.changed();
    return true;
  }

  /**
   * Everything waiting for the owner now, on the PCs that are on: their approvals (newest first), with the PC.
   *
   * @returns The approvals and their PCs.
   */
  waiting(): Array<{ pc: HubPresence; item: HubApproval; sent?: string }> {
    const out: Array<{ pc: HubPresence; item: HubApproval; sent?: string }> = [];
    for (const [id, snap] of this.approvals) {
      const pc = this.presence.find((d) => d.id === id && d.kind === "pc" && d.online);
      if (!pc) continue;
      for (const item of snap.items) {
        const sent = this.approvalActions.get(`${id}/${item.requestId}`);
        out.push({ pc, item, ...(sent ? { sent } : {}) });
      }
    }
    return out.sort((a, b) => b.item.at - a.item.at);
  }

  /**
   * Answers an approval waiting on a PC: a sealed `approval_answer` to that PC, which applies it as its own card does
   * (the PC takes answers only from the owner's paired phones and hub pages).
   *
   * @param pcId - The PC.
   * @param a - The approval.
   * @param decision - Allow or deny.
   * @param forMinutes - "Allow for a while", in minutes (allow only).
   * @param edited - "Edit" on an editable step: the command to run instead (allow only; the PC checks it again).
   * @returns Whether it was sent.
   */
  async answerApproval(pcId: string, a: HubApproval, decision: "allow" | "deny" | "clear", forMinutes?: number, edited?: string): Promise<boolean> {
    const id = this.ident;
    const pc = this.presence.find((d) => d.id === pcId && d.kind === "pc");
    if (!id || !pc?.online || !this.connected) return false;
    const edit = decision === "allow" && a.editable && edited ? edited : undefined;
    const mins = decision === "allow" && a.forWhile && forMinutes && !edit ? Math.min(forMinutes, HUB_LIMITS.approvalForMaxMin) : 0;
    const env = await sealMessage({ from: id.deviceId, to: pc.id, kind: "approval_answer" }, { type: "approval_answer", requestId: a.requestId, conversationId: a.conversationId, decision, ...(mins ? { forMinutes: mins } : {}), ...(edit ? { edited: edit } : {}), at: Date.now() }, id.privateKey, pc.publicKey);
    if (!(await this.sendEnv(env))) return false;
    this.refused.delete(a.requestId);
    this.approvalActions.set(`${pc.id}/${a.requestId}`, edit ? "edit" : mins ? "while" : decision);
    this.changed();
    return true;
  }

  /**
   * A PC's report of one of its task-inbox tasks: added to the task list, or its state, branch and result updated.
   * Reports can arrive out of order from the hub's queue, so an older one never overwrites a newer one.
   */
  private async onInboxTask(from: string, r: HubInboxTask): Promise<void> {
    const pc = this.presence.find((d) => d.id === from);
    const status: TaskStatus = r.state;
    let task = this.tasks.find((t) => t.inbox?.deviceId === from && t.taskId === r.taskId);
    // A newer PC may report a state this page does not know, or no title: shown as it came, never a crash.
    const label = INBOX_LABEL[r.state] ?? { he: String(r.state), en: String(r.state) };
    const title = typeof r.title === "string" ? r.title : r.taskId;
    if (!task) {
      task = { taskId: r.taskId, title, spec: "", executor: r.executor === "claude" ? "claude-cloud" : r.executor === "local" || r.executor === "gemini" ? "pc-local" : "pc-antigravity", ifOffline: "wait", route: r.executor === "claude" ? "claude-cloud" : "pc", to: from, toName: pc?.name ?? "PC", createdAt: r.at || Date.now(), status, history: [] };
      this.tasks.unshift(task);
    } else if (task.inbox && task.inbox.at > r.at) {
      return;
    } else if (sameInboxReport(task, r, from)) {
      // The PC repeats a report that changes nothing: no save and no redraw of the whole task list.
      return;
    }
    // The PC's report replaces its earlier "Started on the PC." answer: the card follows the report from here on.
    const sent = this.taskActions.get(r.taskId);
    if (sent?.action === "inbox-run" && sent.result?.ok) this.taskActions.delete(r.taskId);
    task.title = title;
    task.status = status;
    task.inbox = inboxMetaOf(r, from);
    if (r.result) task.line = r.result;
    else delete task.line;
    if (r.branch) task.branch = r.branch;
    if (pc) task.toName = pc.name;
    if (task.history.at(-1)?.en !== label.en) task.history.push({ t: r.at || Date.now(), ...label });
    await this.saveTasks();
  }

  // ---- tasks ----

  /**
   * Where a task would go now, with its reason and cost (the send form's route line).
   *
   * @param executor - Who should do it.
   * @param ifOffline - What to do when no PC is on.
   * @param cloudAvailable - Whether the Claude cloud path is set up and on (from the signed-in state; assumed when unknown).
   * @returns The decision.
   */
  route(executor: HubExecutor, ifOffline: HubIfOffline, cloudAvailable: boolean): RouteDecision {
    const r = chooseRoute({ executor, ifOffline }, this.presence, { cloudAvailable: cloudAvailable && !!this.ident?.hubKey });
    if (!this.remembered || r.route === "none") return r;
    // The last known list: whether the PC is on is not known, and a backup relay holds nothing for a PC that is off.
    const name = this.presence.find((d) => d.id === r.to)?.name ?? "PC";
    const via = RELAY_PATH_LABELS[this.relayPath];
    if (r.route === "pc") return { ...r, reason: { he: `${name} ${via.he}, אם הוא דלוק (המרכז לא זמין)`, en: `${name} ${via.en}, if it is on (the hub is unavailable)` } };
    if (r.route === "wait") return { ...r, reason: { he: `המרכז לא זמין; המשימה מחכה בטלפון עד שיהיה חיבור ל-${name}`, en: `The hub is unavailable; the task waits on this phone until ${name} can be reached` } };
    return r;
  }

  /**
   * Sends a task: routes it, seals it to the recipient, and keeps it here. Without a connection it waits in the
   * outbox and goes when the page connects.
   *
   * @param text - What to do (first line is the title).
   * @param executor - Who should do it.
   * @param ifOffline - What to do when no PC is on.
   * @param cloudAvailable - Whether the Claude cloud path is available.
   * @returns The task, or an error when nowhere can take it.
   */
  async send(text: string, executor: HubExecutor, ifOffline: HubIfOffline, cloudAvailable: boolean): Promise<PageTask | { error: { he: string; en: string } }> {
    const spec = text.trim().slice(0, HUB_LIMITS.specChars);
    if (!spec) return { error: { he: "כתוב מה לעשות", en: "Write what to do" } };
    const r = this.route(executor, ifOffline, cloudAvailable);
    if (r.route === "none" || !r.to) return { error: r.reason };
    const toName = r.to === "hub" ? "Claude cloud" : (this.presence.find((d) => d.id === r.to)?.name ?? "PC");
    const task: PageTask = { taskId: randomB64url(12), title: spec.split("\n")[0]!.slice(0, 120), spec, executor, ifOffline, route: r.route, to: r.to, toName, createdAt: Date.now(), status: "outbox", history: [{ t: Date.now(), he: `נוצר · נותב: ${r.reason.he}`, en: `Created · routed: ${r.reason.en}` }] };
    this.tasks.unshift(task);
    await this.saveTasks();
    await this.deliver(task);
    return task;
  }

  /** Seals and sends one task (or leaves it in the outbox while offline). */
  private async deliver(task: PageTask): Promise<void> {
    const id = this.ident;
    if (!id || !this.connected || !task.to) return;
    const recipient = task.to === "hub" ? id.hubKey : this.pcKey(task.to);
    if (!recipient) {
      task.status = "failed";
      task.line = REFUSAL["no-recipient"][document.documentElement.lang === "en" ? "en" : "he"];
      return this.saveTasks();
    }
    const env = await sealMessage({ from: id.deviceId, to: task.to, kind: task.route === "claude-cloud" ? "cloud" : "task" }, { type: "task", taskId: task.taskId, title: task.title, spec: task.spec, executor: task.executor, ifOffline: task.ifOffline, createdAt: new Date(task.createdAt).toISOString() }, id.privateKey, recipient);
    task.envId = env.id;
    const via = await this.sendEnv(env);
    if (!via) return;
    // The hub answers "sent" / "queued"; a backup relay has no answer: the task counts as sent on its way.
    if (via !== "hub") {
      task.status = "sent";
      task.history.push({ t: Date.now(), he: `נשלח ${RELAY_PATH_LABELS[via].he}`, en: `Sent ${RELAY_PATH_LABELS[via].en}` });
    }
    await this.saveTasks();
  }

  /** Sends what waited for a connection. */
  private async flushOutbox(): Promise<void> {
    for (const t of this.tasks.filter((x) => x.status === "outbox")) await this.deliver(t);
  }

  /**
   * Sends a task again (after it failed or expired), routed again from now.
   *
   * @param task - The old task.
   * @param cloudAvailable - Whether the Claude cloud path is available.
   * @param executor - Another executor (e.g. "claude-cloud" for "send to the cloud instead").
   * @returns The new task or an error.
   */
  resend(task: PageTask, cloudAvailable: boolean, executor: HubExecutor = task.executor): Promise<PageTask | { error: { he: string; en: string } }> {
    return this.send(task.spec, executor, task.ifOffline, cloudAvailable);
  }

  /**
   * Removes a task from this browser (an outbox one is never sent).
   *
   * @param taskId - The task.
   */
  async remove(taskId: string): Promise<void> {
    this.tasks = this.tasks.filter((t) => t.taskId !== taskId);
    await this.saveTasks();
  }

  /**
   * Whether a waiting task is past what the hub keeps (24 hours), so it is shown as expired.
   *
   * @param t - The task.
   * @returns True when expired.
   */
  static expired(t: PageTask): boolean {
    return !t.inbox && !t.drive?.only && (t.status === "waiting" || t.status === "outbox") && Date.now() - t.createdAt > HUB_LIMITS.defaultTtl * 1000;
  }
}
