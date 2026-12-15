/**
 * The desktop approval broker (task r-20261205-42): every approval that may be answered from another device (the
 * phone's notification, a watch, ntfy) gets a signed challenge from this computer, and a remote answer counts only
 * when that challenge checks out:
 *
 * - **Risk:** the step is classified LOW / MEDIUM / HIGH by the agent's desktop classifier (desktop-risk.ts).
 * - **Signed:** the challenge (nonce, task, step, risk, expiry) is signed with HMAC-SHA256 (default) or Ed25519
 *   ({@link BrokerOptions.alg}) under a key that never leaves this computer (node:crypto only), so a changed risk,
 *   step or expiry is refused. With Ed25519 a watch or phone can also check that a challenge came from this computer
 *   with {@link ApprovalBroker.publicKey} (it never holds a secret).
 * - **Short:** it works for 120 s ({@link APPROVAL_TTL_MS}); after that the answer belongs to the card at the desktop.
 * - **Single use:** the nonce is spent atomically before the answer counts, so a replay (also after a restart) is
 *   refused: in SQLite one `INSERT OR IGNORE` on the nonce's primary key (one row changed: the first answer);
 *   otherwise one synchronous check-and-set (Node runs it without interleaving), then written to disk.
 * - **HIGH stays home:** a HIGH or blocked step may only be denied remotely; Approve is for the desktop.
 *
 * Persistence: the keys in an atomic JSON file (temp file + rename) in the data folder; the spent nonces in SQLite
 * (`node:sqlite`, {@link BrokerOptions.nonceDb}) where the runtime has it. The desktop app's Electron runs Node 20,
 * where it is missing (server.ts loads it on demand for that reason), so there the nonces stay in the JSON file:
 * this check must never be unavailable.
 */
import { createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign as edSign, timingSafeEqual, verify as edVerify, type KeyObject } from "node:crypto";
import { readFile, rename, writeFile, unlink } from "node:fs/promises";
import { APPROVAL_TTL_MS, classifyCommand, classifyFileChange, type RiskLevel, type RiskVerdict } from "@kesher/agent";

/** What the broker needs of a waiting approval to classify it (an `approval_request` event's fields). */
export interface ApprovalStep {
  /** The tool (run_command, write_file, edit_file, …). */
  name: string;
  input?: Record<string, unknown>;
  /** The folder the command runs in (so a delete outside it is caught). */
  folder?: string;
  /** Set for a browser or computer step (its picture cannot be checked on a small screen). */
  control?: unknown;
}

/**
 * Classifies a waiting approval: a command by every part of its chain, a file change by its path (KesherAI's own
 * policy files are HIGH and blocked), a browser or computer step HIGH, anything else MEDIUM. `forceHigh` raises the
 * level for what the existing rules already keep with the user (hub-approvals.ts userOnlyApproval).
 *
 * @param step - The approval's tool, input, folder and control card.
 * @param forceHigh - True when another rule already marks the step high-risk.
 * @returns The verdict (only classifies strings; nothing is run).
 */
export function classifyApproval(step: ApprovalStep, forceHigh = false): RiskVerdict {
  const input = step.input ?? {};
  let v: RiskVerdict;
  if (step.control) v = { level: "HIGH", blocked: false, reason: "a browser or computer step", parts: [] };
  else if (step.name === "run_command" && typeof input.command === "string") v = classifyCommand(input.command, step.folder);
  else if ((step.name === "write_file" || step.name === "edit_file") && typeof input.path === "string") v = classifyFileChange(input.path);
  else v = { level: "MEDIUM", blocked: false, reason: "a step that needs approval", parts: [] };
  return forceHigh && v.level !== "HIGH" ? { ...v, level: "HIGH" } : v;
}

/** Whether a verdict lets a remote device say yes (LOW and MEDIUM that are not blocked). */
export function remoteMayApprove(v: Pick<RiskVerdict, "level" | "blocked">): boolean {
  return v.level !== "HIGH" && !v.blocked;
}

/** The error a refused phone Approve of a HIGH-risk step returns (Settings › Phone › block high-risk approvals). */
export const PHONE_HIGH_RISK_REFUSED = "אישור פעולה מסוכנת רק מהמחשב / High-risk steps are approved on the computer only";

/**
 * Whether the "block approving high-risk steps from the phone" setting refuses this answer: only when the setting is
 * on, the answer is a yes (allow or always), it comes from another device (not this computer), and the step is HIGH
 * or blocked by {@link classifyApproval}. A Deny is never refused; LOW and MEDIUM steps are unaffected.
 *
 * @param step - The waiting approval's tool, input, folder and control card.
 * @param o - `setting` the config's blockHighRiskPhone; `local` whether the request is from this computer;
 *   `decision` the answer; `forceHigh` true when another rule already marks the step high-risk (askRisk).
 * @returns True when the server must refuse the answer.
 */
export function phoneApproveBlocked(step: ApprovalStep, o: { setting: boolean; local: boolean; decision: string; forceHigh?: boolean }): boolean {
  if (!o.setting || o.local || o.decision === "deny") return false;
  return !remoteMayApprove(classifyApproval(step, !!o.forceHigh));
}

/** The signed fields of one challenge. */
export interface ChallengeClaims {
  v: 1;
  /** The single-use nonce (16 random bytes, base64url). */
  n: string;
  /** The task or chat the approval belongs to. */
  t: string;
  /** The step (the approval's request id). */
  s: string;
  /** The risk level. */
  r: RiskLevel;
  /** 1: blocked (never approved remotely). */
  b: 0 | 1;
  /** When it stops working (ms since 1970). */
  e: number;
}

/** What a remote answer gave: accepted, or why not (then the desktop card decides). */
export type BrokerResult = "ok" | "malformed" | "bad-signature" | "mismatch" | "expired" | "replayed" | "desktop-only" | "store-error";

/** The file the broker keeps: its keys and (without SQLite) the nonces spent while they could still be used. */
interface BrokerFile {
  v: 1;
  /** The HMAC key (32 bytes, base64url). */
  key: string;
  /** The Ed25519 private key (PKCS#8 DER, base64url), made the first time it is needed. */
  ed?: string;
  spent: Record<string, number>;
}

/** How challenges are signed: HMAC-SHA256 (a shared secret) or Ed25519 (anyone with the public key can check). */
export type BrokerAlg = "hmac" | "ed25519";

/** Optional broker settings. */
export interface BrokerOptions {
  /** The signature (default "hmac"). */
  alg?: BrokerAlg;
  /** The SQLite file for spent nonces; used when the runtime has `node:sqlite`, else the JSON file keeps them. */
  nonceDb?: string;
}

/** The smallest piece of `node:sqlite` used here (so the type does not need the module at build time on Node 20). */
interface NonceDb {
  exec(sql: string): void;
  prepare(sql: string): { run(...a: unknown[]): { changes: number | bigint } };
  close(): void;
}

const DOMAIN = "kesher-approval-v1.";

/** The saved Ed25519 private key, or undefined when it is missing or not an Ed25519 key. */
function readEdKey(ed: unknown): KeyObject | undefined {
  if (typeof ed !== "string") return undefined;
  try {
    const key = createPrivateKey({ key: Buffer.from(ed, "base64url"), format: "der", type: "pkcs8" });
    return key.asymmetricKeyType === "ed25519" ? key : undefined;
  } catch {
    return undefined;
  }
}

const NONCE_SCHEMA = "CREATE TABLE IF NOT EXISTS spent (nonce TEXT PRIMARY KEY, exp INTEGER NOT NULL) WITHOUT ROWID;";

/**
 * Mints and checks signed single-use challenges for remote approvals (see the file's notes).
 */
export class ApprovalBroker {
  private key?: Buffer;
  private edKey?: KeyObject;
  private edPublic?: KeyObject;
  /** Spent nonce → its challenge's expiry (kept until then; a later answer is expired anyway). Without SQLite only. */
  private readonly spent = new Map<string, number>();
  private db?: NonceDb;
  private ready?: Promise<void>;
  private writing: Promise<void> = Promise.resolve();
  /** The signature this broker uses. */
  readonly alg: BrokerAlg;
  private readonly nonceDb?: string;

  /**
   * @param file - The JSON file in the data folder; absent: kept in memory only (tests, worker mode).
   * @param ttlMs - How long a challenge works (default 120 s).
   * @param now - The clock (tests move it).
   * @param opts - The signature (HMAC or Ed25519) and the SQLite nonce file.
   */
  constructor(
    private readonly file?: string,
    readonly ttlMs = APPROVAL_TTL_MS,
    private readonly now: () => number = Date.now,
    opts: BrokerOptions = {},
  ) {
    this.alg = opts.alg ?? "hmac";
    this.nonceDb = opts.nonceDb;
  }

  /** Closes the SQLite nonce file (tests; the server keeps it open while it runs). */
  close(): void {
    this.db?.close();
    this.db = undefined;
  }

  /** Where spent nonces live: "sqlite" once loaded with a usable `node:sqlite`, otherwise "json". */
  async nonceStore(): Promise<"sqlite" | "json"> {
    await this.load();
    return this.db ? "sqlite" : "json";
  }

  /**
   * The Ed25519 public key (SPKI DER, base64url) a watch or phone keeps to check challenges came from this computer.
   *
   * @returns The key, or undefined when this broker signs with HMAC.
   */
  async publicKey(): Promise<string | undefined> {
    await this.load();
    return this.edPublic?.export({ format: "der", type: "spki" }).toString("base64url");
  }

  /** Loads the keys and spent nonces once (a missing or broken file starts fresh with new keys). */
  private load(): Promise<void> {
    this.ready ??= (async () => {
      const raw = this.file ? await readFile(this.file, "utf8").catch(() => "") : "";
      let data: Partial<BrokerFile> = {};
      try {
        data = raw ? (JSON.parse(raw) as Partial<BrokerFile>) : {};
      } catch {
        data = {};
      }
      const key = typeof data.key === "string" ? Buffer.from(data.key, "base64url") : undefined;
      let fresh = !key || key.length !== 32;
      this.key = key && !fresh ? key : randomBytes(32);
      // An Ed25519 key made earlier is kept (also in HMAC mode, so switching back does not lose it).
      this.edKey = fresh ? undefined : readEdKey(data.ed);
      if (this.alg === "ed25519") {
        if (!this.edKey) {
          this.edKey = generateKeyPairSync("ed25519").privateKey;
          fresh = true;
        }
        this.edPublic = createPublicKey(this.edKey);
      }
      if (this.nonceDb) {
        const path = this.nonceDb;
        this.db = await import("node:sqlite")
          .then((m) => {
            const db = new m.DatabaseSync(path) as unknown as NonceDb;
            db.exec("PRAGMA journal_mode = WAL;");
            db.exec(NONCE_SCHEMA);
            return db;
          })
          .catch(() => undefined);
      }
      const now = this.now();
      for (const [n, e] of Object.entries(data.spent ?? {})) {
        if (typeof e !== "number" || e < now) continue;
        // Moving from the JSON file to SQLite: carry over the nonces still in their 120 s.
        if (this.db) this.db.prepare("INSERT OR IGNORE INTO spent (nonce, exp) VALUES (?, ?)").run(n, e);
        else this.spent.set(n, e);
      }
      if (fresh || (this.db && Object.keys(data.spent ?? {}).length)) await this.persist();
    })();
    return this.ready;
  }

  /**
   * Spends a nonce: "ok" for the first answer only, then "replayed". In SQLite the primary key makes the insert the atomic step (also
   * across processes); in the map the check and set run in one synchronous block, then the file is written.
   */
  private async spend(nonce: string, exp: number): Promise<"ok" | "replayed" | "store-error"> {
    if (this.db) {
      try {
        const now = this.now();
        this.db.prepare("DELETE FROM spent WHERE exp < ?").run(now);
        const { changes } = this.db.prepare("INSERT OR IGNORE INTO spent (nonce, exp) VALUES (?, ?)").run(nonce, exp);
        return Number(changes) === 1 ? "ok" : "replayed";
      } catch {
        return "store-error";
      }
    }
    if (this.spent.has(nonce)) return "replayed";
    this.spent.set(nonce, exp);
    return (await this.persist()) ? "ok" : "store-error";
  }

  /** Writes the file atomically (temp file + rename), one write at a time. Resolves false when it failed. */
  private persist(): Promise<boolean> {
    const file = this.file;
    if (!file) return Promise.resolve(true);
    const run = this.writing.then(async () => {
      const now = this.now();
      for (const [n, e] of this.spent) if (e < now) this.spent.delete(n);
      const ed = this.edKey?.export({ format: "der", type: "pkcs8" }).toString("base64url");
      const body: BrokerFile = { v: 1, key: this.key!.toString("base64url"), ...(ed ? { ed } : {}), spent: Object.fromEntries(this.spent) };
      const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      try {
        await writeFile(tmp, JSON.stringify(body), { encoding: "utf8", mode: 0o600 });
        await rename(tmp, file);
        return true;
      } catch {
        await unlink(tmp).catch(() => undefined);
        return false;
      }
    });
    this.writing = run.then(() => undefined);
    return run;
  }

  /** The signature of an encoded payload (HMAC-SHA256 or Ed25519, by {@link alg}). */
  private sign(payload: string): Buffer {
    const data = Buffer.from(DOMAIN + payload);
    return this.alg === "ed25519" ? edSign(null, data, this.edKey!) : createHmac("sha256", this.key!).update(data).digest();
  }

  /** Whether a signature is this computer's for the payload (constant-time for HMAC). */
  private signatureOk(payload: string, got: Buffer): boolean {
    if (this.alg === "ed25519") return got.length === 64 && edVerify(null, Buffer.from(DOMAIN + payload), this.edPublic!, got);
    const want = this.sign(payload);
    return got.length === want.length && timingSafeEqual(got, want);
  }

  /**
   * Mints a challenge for one approval: a fresh nonce, the task and step, the risk and an expiry 120 s from now,
   * signed by this computer.
   *
   * @param taskId - The task or chat.
   * @param step - The approval's request id.
   * @param verdict - The step's risk verdict.
   * @returns The token (`payload.signature`, base64url) and its claims.
   */
  async issue(taskId: string, step: string, verdict: Pick<RiskVerdict, "level" | "blocked">): Promise<{ token: string; claims: ChallengeClaims }> {
    await this.load();
    const claims: ChallengeClaims = { v: 1, n: randomBytes(16).toString("base64url"), t: taskId, s: step, r: verdict.level, b: verdict.blocked ? 1 : 0, e: this.now() + this.ttlMs };
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    return { token: `${payload}.${this.sign(payload).toString("base64url")}`, claims };
  }

  /**
   * Checks an answer to a challenge. The order: the signature, the fields, that it is for this task and step, the
   * expiry, then the nonce is spent (once, atomically, and saved before "ok"), then the risk: a remote Approve of a
   * HIGH or blocked step is refused. Any refusal leaves the decision to the card at the desktop.
   *
   * @param token - The challenge token.
   * @param decision - The answer.
   * @param from - "remote" (phone, watch, ntfy) or "desktop".
   * @param expect - The task and step the answer arrived for (must match the signed ones).
   * @returns "ok", or why the answer does not count.
   */
  async verify(token: string, decision: "allow" | "deny", from: "remote" | "desktop", expect?: { taskId: string; step: string }): Promise<BrokerResult> {
    await this.load();
    const claims = this.check(token);
    if (typeof claims === "string") return claims;
    if (expect && (claims.t !== expect.taskId || claims.s !== expect.step)) return "mismatch";
    if (this.now() > claims.e) return "expired";
    // The atomic part (see spend).
    const spent = await this.spend(claims.n, claims.e);
    if (spent !== "ok") return spent;
    if (from === "remote" && decision === "allow" && !remoteMayApprove({ level: claims.r, blocked: claims.b === 1 })) return "desktop-only";
    return "ok";
  }

  /** The claims of a well-signed token, or why not. */
  private check(token: string): ChallengeClaims | "malformed" | "bad-signature" {
    if (typeof token !== "string" || token.length > 2048) return "malformed";
    const [payload, sig, extra] = token.split(".");
    if (!payload || !sig || extra !== undefined || !/^[\w-]+$/.test(payload) || !/^[\w-]+$/.test(sig)) return "malformed";
    if (!this.signatureOk(payload, Buffer.from(sig, "base64url"))) return "bad-signature";
    let c: Partial<ChallengeClaims>;
    try {
      c = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<ChallengeClaims>;
    } catch {
      return "malformed";
    }
    const ok = c.v === 1 && typeof c.n === "string" && typeof c.t === "string" && typeof c.s === "string" && (c.r === "LOW" || c.r === "MEDIUM" || c.r === "HIGH") && (c.b === 0 || c.b === 1) && typeof c.e === "number";
    return ok ? (c as ChallengeClaims) : "malformed";
  }
}
