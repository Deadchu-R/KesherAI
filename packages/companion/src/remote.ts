/**
 * The Companion's sealed command channel to the hub (docs: WORK_LIST "Reach the Companion from the phone while KesherAI
 * is down"). It is its own paired device on the hub (kind `companion`, same pairing code + fingerprint as the PC's),
 * with its own key, so nothing here needs KesherAI to be running or to share its key.
 *
 * It polls `POST /api/companion/poll` over HTTPS (no port is opened). The phone's command arrives sealed; the rules in
 * companion-remote.ts decide whether it runs (allow-list, expiry, one use, rate limit, a pinned phone key), and a short
 * sealed result goes back to the phone on the next call. The hub sees only who talks to whom, never what.
 */
import { chmod, readFile, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { replaceFile, uniqueTmp } from "./replace-file.js";
import {
  COMPANION_ACTION_COMMAND,
  COMPANION_KIND_CMD,
  COMPANION_KIND_RESULT,
  CompanionNonces,
  CompanionRateLimit,
  checkCompanionCmd,
  companionFingerprint,
  generateCompanionKeys,
  importCompanionKeys,
  nextPollDelay,
  openCompanionEnvelope,
  parseCompanionCmd,
  pinPhones,
  refusalSay,
  sealCompanionBody,
  type CompanionEnvelope,
  type CompanionKey,
  type CompanionResult,
  type PollState,
} from "./companion-remote.js";
import type { CommandResult } from "./types.js";

/** What is kept on disk (`companion-hub.json`, 0600, in KesherAI's data folder). */
export interface RemoteState {
  url: string;
  keyJwk: string;
  deviceId?: string;
  token?: string;
  /** Phone keys pinned on first sight (id to key). */
  pins: Record<string, string>;
  /** Command ids already handled, with their expiry (the replay memory). */
  nonces: Array<[string, number]>;
  /** When the commands counted by the rate limit ran (so a restart of the Companion does not reset the limit). */
  rate?: number[];
}

/** What the page and the API show. */
export interface RemoteStatus {
  linked: boolean;
  /** While pairing: the code to approve on the hub page and this key's fingerprint to compare. */
  pairing?: { code: string; fingerprint: string; expiresAt: number };
  url?: string;
  lastPollAt?: number;
  /** A short reason the last poll failed (never a secret). */
  error?: string;
}

/** What the channel needs from outside, so tests run without a network or processes. */
export interface RemoteDeps {
  file: string;
  /** The hub address KesherAI already uses (from its config), offered when none is given. */
  defaultUrl: () => Promise<string | undefined>;
  /** Runs a Companion command by name (the same handler the tray and the local API use). */
  run: (name: string) => Promise<CommandResult>;
  fetch?: typeof fetch;
  now?: () => number;
  /** Where the PC is called by (shown in the owner's device list). */
  deviceName?: string;
}

/**
 * Accepts https hub addresses (and http on this computer, for tests), without credentials, query or fragment.
 *
 * @param url - What was typed.
 * @returns The clean address, or undefined.
 */
export function cleanHubAddress(url: string): string | undefined {
  try {
    const u = new URL(url.trim());
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return undefined;
    if (u.username || u.password || u.search || u.hash) return undefined;
    return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return undefined;
  }
}

/** The command channel. */
export class CompanionRemote {
  private state?: RemoteState;
  private key?: { privateKey: CompanionKey; publicKey: string };
  /** The private key just made, until pairing saves it. */
  private newJwk?: string;
  private nonces = new CompanionNonces();
  private limit = new CompanionRateLimit();
  private pairing?: RemoteStatus["pairing"];
  private pairTimer?: NodeJS.Timeout;
  private timer?: NodeJS.Timeout;
  private lastPollAt?: number;
  private error?: string;
  private poll: PollState = { idle: 0, failures: 0 };
  private ack: string[] = [];
  private out: CompanionEnvelope[] = [];
  private busy = false;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;

  /** @param d - What the channel needs from outside. */
  constructor(private readonly d: RemoteDeps) {
    this.fetchFn = d.fetch ?? fetch;
    this.now = d.now ?? Date.now;
  }

  /** Reads the saved state (once). */
  async load(): Promise<void> {
    try {
      const s = JSON.parse(await readFile(this.d.file, "utf8")) as RemoteState;
      if (typeof s.url === "string" && typeof s.keyJwk === "string") {
        this.state = { url: s.url, keyJwk: s.keyJwk, ...(s.deviceId && s.token ? { deviceId: s.deviceId, token: s.token } : {}), pins: s.pins && typeof s.pins === "object" ? s.pins : {}, nonces: Array.isArray(s.nonces) ? s.nonces : [] };
        this.nonces = new CompanionNonces(this.state.nonces);
        this.limit = new CompanionRateLimit(undefined, undefined, Array.isArray(s.rate) ? s.rate : []);
      }
    } catch {
      /* not linked yet */
    }
  }

  /** The save in progress: saves run one after another (see {@link save}). */
  private saving: Promise<void> = Promise.resolve();

  /**
   * Saves the state (0600; the token and the private key are in it). Saves run one at a time, each writing the state as
   * it is when its turn comes: on Windows a rename can wait for a reader and retry, so two saves at once could land in
   * the wrong order and an older replay memory would overwrite a newer one (seen in the Windows release check, 11.12).
   */
  private save(): Promise<void> {
    const run = this.saving.then(() => this.saveNow());
    this.saving = run.catch(() => undefined);
    return run;
  }

  private async saveNow(): Promise<void> {
    if (!this.state) return;
    this.state.nonces = this.nonces.snapshot();
    this.state.rate = this.limit.snapshot();
    const tmp = uniqueTmp(this.d.file);
    await writeFile(tmp, JSON.stringify(this.state), { mode: 0o600 });
    await chmod(tmp, 0o600).catch(() => undefined);
    await replaceFile(tmp, this.d.file);
  }

  /** @returns What to show. */
  status(): RemoteStatus {
    return { linked: !!this.state?.token, ...(this.pairing ? { pairing: this.pairing } : {}), ...(this.state?.url ? { url: this.state.url } : {}), ...(this.lastPollAt ? { lastPollAt: this.lastPollAt } : {}), ...(this.error ? { error: this.error } : {}) };
  }

  private async ownKey(): Promise<{ privateKey: CompanionKey; publicKey: string }> {
    if (this.key) return this.key;
    if (this.state?.keyJwk) return (this.key = await importCompanionKeys(this.state.keyJwk));
    const k = await generateCompanionKeys();
    this.newJwk = k.jwk;
    return (this.key = { privateKey: k.privateKey, publicKey: k.publicKey });
  }

  private async post(path: string, body: unknown, token?: string): Promise<{ status: number; data: Record<string, unknown> }> {
    const r = await this.fetchFn(`${this.state!.url}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: r.status, data };
  }

  /**
   * Starts pairing: the hub gives a code to approve on its page (signed in as the owner); this polls until it is.
   *
   * @param url - The hub address; the one KesherAI uses when left out.
   * @returns The code, the fingerprint to compare and when it ends.
   */
  async pair(url?: string): Promise<NonNullable<RemoteStatus["pairing"]>> {
    const clean = cleanHubAddress(url ?? (await this.d.defaultUrl()) ?? "");
    if (!clean) throw new Error("Enter the hub address (https://…).");
    const k = await this.ownKey();
    const jwk = this.state?.keyJwk ?? this.newJwk;
    if (!jwk) throw new Error("No key.");
    this.state = { url: clean, keyJwk: jwk, pins: this.state?.pins ?? {}, nonces: this.nonces.snapshot() };
    const r = await this.post("/api/pair/start", { publicKey: k.publicKey, kind: "companion", name: (this.d.deviceName ?? `${hostname()} Companion`).slice(0, 60) });
    if (r.status !== 200 || typeof r.data.code !== "string" || typeof r.data.pollSecret !== "string") throw new Error(typeof r.data.error === "string" ? r.data.error : "The hub did not start pairing.");
    const expiresAt = this.now() + Number(r.data.expiresIn ?? 300) * 1000;
    this.pairing = { code: r.data.code, fingerprint: await companionFingerprint(k.publicKey), expiresAt };
    this.pollPairing(r.data.pollSecret, expiresAt);
    return this.pairing;
  }

  private pollPairing(secret: string, until: number): void {
    clearTimeout(this.pairTimer);
    const tick = async (): Promise<void> => {
      if (this.now() > until) return void (this.pairing = undefined);
      try {
        const r = await this.post("/api/pair/poll", { pollSecret: secret });
        if (r.data.status === "paired" && typeof r.data.token === "string" && typeof r.data.deviceId === "string" && this.state) {
          this.state.token = r.data.token;
          this.state.deviceId = r.data.deviceId;
          this.pairing = undefined;
          this.error = undefined;
          await this.save();
          return this.start();
        }
        if (r.status >= 400 && r.status !== 429) return void (this.pairing = undefined);
      } catch {
        /* the hub did not answer: try again */
      }
      this.pairTimer = setTimeout(() => void tick(), 3000);
      this.pairTimer.unref?.();
    };
    void tick();
  }

  /** Forgets the pairing here (the device should also be removed on the hub page). */
  async unlink(): Promise<void> {
    this.stop();
    clearTimeout(this.pairTimer);
    this.pairing = undefined;
    if (this.state) {
      this.state = { url: this.state.url, keyJwk: this.state.keyJwk, pins: {}, nonces: this.nonces.snapshot() };
      await this.save();
    }
  }

  /** Starts polling (when paired). */
  start(): void {
    if (!this.state?.token || this.timer) return;
    this.schedule(0);
  }

  /** Stops polling. */
  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(ms: number): void {
    this.timer = setTimeout(() => void this.tick(), ms);
    this.timer.unref?.();
  }

  private async tick(): Promise<void> {
    this.timer = undefined;
    try {
      const had = await this.pollOnce();
      this.poll = had ? { idle: 0, failures: 0 } : { idle: this.poll.idle + 1, failures: 0 };
      this.error = undefined;
    } catch (e) {
      this.poll = { idle: 0, failures: this.poll.failures + 1 };
      this.error = (e as Error).message.slice(0, 120);
      if (/unlinked/.test(this.error)) return;
    }
    if (this.state?.token) this.schedule(nextPollDelay(this.poll));
  }

  /**
   * One poll: hands in what was handled, handles what came, and sends the results at once.
   *
   * @returns Whether any command came.
   */
  async pollOnce(): Promise<boolean> {
    const st = this.state;
    if (!st?.token || !st.deviceId || this.busy) return false;
    this.busy = true;
    try {
      const r = await this.post("/api/companion/poll", { ack: this.ack.splice(0), out: this.out.splice(0) }, st.token);
      if (r.status === 401) {
        this.stop();
        st.token = undefined;
        await this.save();
        throw new Error("unlinked: the hub does not know this Companion (pair it again)");
      }
      if (r.status !== 200) throw new Error(`hub ${r.status}${typeof r.data.error === "string" ? ` ${r.data.error.slice(0, 60)}` : ""}`);
      this.lastPollAt = this.now();
      if (r.data.rotateDue === true) await this.rotate();
      const phones = Array.isArray(r.data.phones) ? (r.data.phones as Array<{ id: string; publicKey: string }>) : [];
      const pinned = pinPhones(phones, st.pins);
      st.pins = pinned.pins;
      const envs = Array.isArray(r.data.envs) ? (r.data.envs as CompanionEnvelope[]).slice(0, 5) : [];
      for (const env of envs) await this.handle(env, pinned.trusted);
      await this.save();
      if (this.out.length) await this.flush();
      return envs.length > 0;
    } finally {
      this.busy = false;
    }
  }

  /** Sends the sealed results right away (so the phone does not wait for the next poll). */
  private async flush(): Promise<void> {
    const st = this.state;
    if (!st?.token) return;
    try {
      const batch = this.out.splice(0);
      const r = await this.post("/api/companion/poll", { ack: this.ack.splice(0), out: batch }, st.token);
      if (r.status !== 200) this.out.unshift(...batch);
    } catch {
      /* they stay in the outbox for the next poll */
    }
  }

  private async rotate(): Promise<void> {
    const st = this.state;
    if (!st?.token) return;
    const r = await this.post("/api/rotate", {}, st.token);
    if (r.status === 200 && typeof r.data.token === "string") {
      st.token = r.data.token;
      await this.save();
    }
  }

  /** Opens, checks and runs one command; queues the sealed result. A bad envelope is acknowledged and dropped. */
  private async handle(env: CompanionEnvelope, trusted: Record<string, string>): Promise<void> {
    const st = this.state!;
    if (typeof env?.id !== "string" || this.ack.length > 50) return;
    this.ack.push(env.id);
    const phoneKey = trusted[env.from];
    if (env.kind !== COMPANION_KIND_CMD || env.to !== st.deviceId || !phoneKey) return;
    let cmd;
    try {
      cmd = parseCompanionCmd(await openCompanionEnvelope(env, (await this.ownKey()).privateKey, phoneKey));
    } catch {
      return; // not sealed by that phone for this Companion: dropped, no answer to a stranger
    }
    if (!cmd) return;
    const refused = checkCompanionCmd(cmd, this.now(), this.nonces, this.limit);
    let result: CompanionResult;
    if (refused) {
      const say = refusalSay(refused);
      result = { type: "companion_result", cmdId: cmd.cmdId, ok: false, ...say };
    } else {
      // Saved BEFORE it runs: "restart" / "update" may end this process, and the replay memory and the rate count must survive that.
      await this.save();
      const r = await this.d.run(COMPANION_ACTION_COMMAND[cmd.action]).catch((e: Error) => ({ ok: false, say: { he: `נכשל: ${e.message}`, en: `Failed: ${e.message}` } }) as CommandResult);
      result = { type: "companion_result", cmdId: cmd.cmdId, ok: r.ok, he: r.say.he, en: r.say.en };
    }
    this.out.push(await sealCompanionBody({ from: st.deviceId!, to: env.from, kind: COMPANION_KIND_RESULT }, result, (await this.ownKey()).privateKey, phoneKey));
    if (this.out.length > 5) this.out.shift();
  }
}
