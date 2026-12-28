/**
 * The desktop approval broker (task r-20261205-42): every approval that may be answered from another device (the
 * phone's notification, a watch, ntfy) gets a signed challenge from this computer, and a remote answer counts only
 * when that challenge checks out:
 *
 * - **Risk:** the step is classified LOW / MEDIUM / HIGH by the agent's desktop classifier (desktop-risk.ts).
 * - **Signed:** the challenge (nonce, task, step, risk, expiry) is signed with HMAC-SHA256 under a key that never
 *   leaves this computer (node:crypto only), so a changed risk, step or expiry is refused.
 * - **Short:** it works for 120 s ({@link APPROVAL_TTL_MS}); after that the answer belongs to the card at the desktop.
 * - **Single use:** the nonce is spent in one synchronous check-and-set (Node runs it without interleaving), then
 *   written to disk before the answer counts, so a replay after a restart is refused too.
 * - **HIGH stays home:** a HIGH or blocked step may only be denied remotely; Approve is for the desktop.
 *
 * Persistence: an atomic JSON file (temp file + rename) in the data folder. Not `node:sqlite`: the desktop app's
 * Electron runs Node 20, where it is missing (server.ts loads it on demand for that reason), and this check must
 * never be unavailable.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, rename, writeFile, unlink } from "node:fs/promises";
import { APPROVAL_TTL_MS, POLICY_REASON, classifyCommand, classifyFileChange, type RiskLevel, type RiskVerdict } from "@kesher/agent";

/** What the broker needs of a waiting approval to classify it (an `approval_request` event's fields). */
export interface ApprovalStep {
  /** The tool (run_command, write_file, edit_file, …). */
  name: string;
  input?: Record<string, unknown>;
  /** The folder the command runs in (so a delete outside it is caught). */
  folder?: string;
  /** Why the chat asks, as its card says it. */
  reason?: string;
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
  else if ((step.name === "write_file" || step.name === "edit_file") && typeof input.path === "string") {
    v = classifyFileChange(input.path);
    // The session followed the path's links when it asked (`notes.txt` -> AGENTS.md): its reason says so.
    if (step.reason?.includes(POLICY_REASON)) v = { level: "HIGH", blocked: true, reason: `changes KesherAI's own safety rules (${input.path})`, parts: [] };
  }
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
export type BrokerResult = "ok" | "malformed" | "bad-signature" | "mismatch" | "expired" | "replayed" | "desktop-only" | "store-error" | "wrong-account";

/**
 * Whether a phone answer comes from the owner's own signed-in Google account (6-NT, D5). A missing session, a missing
 * owner or another account never answers.
 *
 * @param owner - The Google account id the computer belongs to.
 * @param session - The account the phone's session proved (undefined: no session).
 */
export function isOwnerAccount(owner: string | undefined, session: string | undefined): boolean {
  return !!owner && !!session && owner === session;
}

/** The file the broker keeps: its key and the nonces spent while they could still be used. */
interface BrokerFile {
  v: 1;
  key: string;
  spent: Record<string, number>;
}

const DOMAIN = "kesher-approval-v1.";

/**
 * Mints and checks signed single-use challenges for remote approvals (see the file's notes).
 */
export class ApprovalBroker {
  private key?: Buffer;
  /** Spent nonce → its challenge's expiry (kept until then; a later answer is expired anyway). */
  private readonly spent = new Map<string, number>();
  private ready?: Promise<void>;
  private writing: Promise<void> = Promise.resolve();

  /**
   * @param file - The JSON file in the data folder; absent: kept in memory only (tests, worker mode).
   * @param ttlMs - How long a challenge works (default 120 s).
   * @param now - The clock (tests move it).
   */
  constructor(
    private readonly file?: string,
    readonly ttlMs = APPROVAL_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  /** Loads the key and spent nonces once (a missing or broken file starts fresh with a new key). */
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
      this.key = key && key.length === 32 ? key : randomBytes(32);
      const now = this.now();
      for (const [n, e] of Object.entries(data.spent ?? {})) if (typeof e === "number" && e >= now) this.spent.set(n, e);
      if (!key || key.length !== 32) await this.persist();
    })();
    return this.ready;
  }

  /** Writes the file atomically (temp file + rename), one write at a time. Resolves false when it failed. */
  private persist(): Promise<boolean> {
    const file = this.file;
    if (!file) return Promise.resolve(true);
    const run = this.writing.then(async () => {
      const now = this.now();
      for (const [n, e] of this.spent) if (e < now) this.spent.delete(n);
      const body: BrokerFile = { v: 1, key: this.key!.toString("base64url"), spent: Object.fromEntries(this.spent) };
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

  /** The signature of an encoded payload. */
  private sign(payload: string): Buffer {
    return createHmac("sha256", this.key!).update(DOMAIN + payload).digest();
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
   * @param account - For a phone answer: the owner's account and the one the session proved (see {@link isOwnerAccount}).
   * @returns "ok", or why the answer does not count.
   */
  async verify(token: string, decision: "allow" | "deny", from: "remote" | "desktop", expect?: { taskId: string; step: string }, account?: { owner?: string; session?: string }): Promise<BrokerResult> {
    await this.load();
    const claims = this.check(token);
    if (typeof claims === "string") return claims;
    if (expect && (claims.t !== expect.taskId || claims.s !== expect.step)) return "mismatch";
    if (this.now() > claims.e) return "expired";
    // A remote answer with an account check only counts from the owner's own account; refused before the nonce is spent.
    if (from === "remote" && account && !isOwnerAccount(account.owner, account.session)) return "wrong-account";
    // The atomic part: check and set in one synchronous block.
    if (this.spent.has(claims.n)) return "replayed";
    this.spent.set(claims.n, claims.e);
    if (!(await this.persist())) return "store-error";
    if (from === "remote" && decision === "allow" && !remoteMayApprove({ level: claims.r, blocked: claims.b === 1 })) return "desktop-only";
    return "ok";
  }

  /** The claims of a well-signed token, or why not. */
  private check(token: string): ChallengeClaims | "malformed" | "bad-signature" {
    if (typeof token !== "string" || token.length > 2048) return "malformed";
    const [payload, sig, extra] = token.split(".");
    if (!payload || !sig || extra !== undefined || !/^[\w-]+$/.test(payload) || !/^[\w-]+$/.test(sig)) return "malformed";
    const got = Buffer.from(sig, "base64url");
    const want = this.sign(payload);
    if (got.length !== want.length || !timingSafeEqual(got, want)) return "bad-signature";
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
