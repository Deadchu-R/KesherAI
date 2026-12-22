/**
 * The desktop side of approvals from a watch or phone (research: gemini-2026-11-30 "Approvals from a Wear OS
 * watch", gemini-2026-12-09 "What other apps do on a smartwatch"). The desktop decides how risky a step is, what
 * may never be approved from a small screen, writes the short line a watch shows, and hands out single-use nonces
 * that fall back to the desktop when the watch does not answer in time. Pure and in-memory: no model, no network.
 */
import { createHash, randomBytes } from "node:crypto";
import { isPolicyPath, policyWriteTarget, splitCompound } from "./command-parse.js";
import { dangerReason } from "./permissions.js";

/** How risky a step is. LOW may run, MEDIUM may be approved from the watch, HIGH only at the desktop. */
export type RiskLevel = "LOW" | "MEDIUM" | "HIGH";

/** The classifier's answer for one step. */
export interface RiskVerdict {
  level: RiskLevel;
  /** True when the step must not run at all from a remote approval (policy files, passwords, payments). */
  blocked: boolean;
  /** Why, in plain words (the first reason found). */
  reason: string;
  /** The simple commands found, for a command (chain parts, subshells, nested shells). */
  parts: string[];
}

/** Commands that only look (no changes): LOW when every part of the chain is one of them. */
const READ_ONLY = /^(ls|dir|cat|type|head|tail|less|more|grep|rg|findstr|pwd|cd|echo|printf|wc|uniq|diff|which|where|whoami|date|get-childitem|gci|get-content|gc|get-item|get-location|select-string|test-path|true|false)$/i;

/**
 * Read-only git subcommands. A package script (`pnpm test`, `pnpm run build`) is not here: it runs whatever the
 * project's package.json says, so the card must not say "only reads". `git branch` only when it lists (not `-D x`, `-m`, or a new
 * name).
 */
const READ_ONLY_SUB = /^(git\s+(status|log|diff|show|rev-parse|ls-files|blame|remote\s+-v)\b|git\s+branch(\s+(-a|-r|-v|-vv|--all|--remotes|--list|--show-current|--verbose))*\s*$)/i;

/** Redirects that write no file: into another stream (`2>&1`) or into nothing (`2>/dev/null`, `2>$null`, `>NUL`). */
const HARMLESS_REDIRECT = /[\d*&]?>&\d|[\d*&]?>>?\s*(\/dev\/null|\$null|nul)(?=\s|$)/gi;

/**
 * Whether one simple command writes a file by a redirect: `>`, `>>`, and also `2>errors.txt`, `&>all.txt`, `*>x`.
 * Read twice, with and without escaped quotes, because a shell and PowerShell disagree on them; either one counts.
 */
function redirectsToFile(part: string): boolean {
  return [part, part.replace(/\\["']/g, "")].some((p) => p.replace(/"[^"]*"|'[^']*'/g, "").replace(HARMLESS_REDIRECT, "").includes(">"));
}

/**
 * Classifies a shell command. Every part of a chain is checked (`ls && rm -rf ~` is HIGH); the highest part wins.
 * Changing a policy file is HIGH and blocked; an always-ask command is HIGH; a command that only reads is LOW;
 * anything else is MEDIUM.
 *
 * @param command - The full command line.
 * @param workspace - The project folder, so a delete outside it is caught.
 * @returns The verdict.
 */
export function classifyCommand(command: string, workspace?: string): RiskVerdict {
  const parts = splitCompound(command);
  const policy = policyWriteTarget(command);
  if (policy) return { level: "HIGH", blocked: true, reason: `changes KesherAI's own safety rules (${policy})`, parts };
  const danger = dangerReason(command, workspace);
  if (danger) return { level: "HIGH", blocked: false, reason: danger, parts };
  const readOnly = parts.length > 0 && parts.every((p) => {
    if (redirectsToFile(p)) return false;
    const verb = p.split(/\s+/)[0]!.replace(/^.*[\\/]/, "");
    return READ_ONLY_SUB.test(p) || READ_ONLY.test(verb);
  });
  return readOnly
    ? { level: "LOW", blocked: false, reason: "only reads", parts }
    : { level: "MEDIUM", blocked: false, reason: "changes files or runs a program", parts };
}

/**
 * Classifies a file change by an agent tool (write_file, edit_file). A policy file is HIGH and blocked; any other
 * file is MEDIUM.
 *
 * @param path - The file the tool would change.
 * @returns The verdict.
 */
export function classifyFileChange(path: string): RiskVerdict {
  return isPolicyPath(path)
    ? { level: "HIGH", blocked: true, reason: `changes KesherAI's own safety rules (${path})`, parts: [] }
    : { level: "MEDIUM", blocked: false, reason: "changes a file", parts: [] };
}

/** A form field the agent wants to fill in a browser or app. */
export interface FormField {
  name?: string;
  id?: string;
  type?: string;
  /** The HTML `autocomplete` value. */
  autocomplete?: string;
  label?: string;
  placeholder?: string;
}

const PASSWORD_WORDS = /pass(word|wd|code|phrase)?\b|\bpwd\b|\bpin\b|\botp\b|one.?time|2fa|mfa|secret|סיסמ|קוד אימות/i;
const PAYMENT_WORDS = /card.?(number|no|num)|\bcc.?(num|number|exp|csc|cvv)|\bcvc\b|\bcvv2?\b|\bcsc\b|security.?code|expir|\biban\b|routing|account.?number|\bswift\b|כרטיס.?אשראי|תוקף|מספר.?חשבון/i;

/**
 * Whether a form field holds a password or a payment detail. The agent never fills those, whatever the approval:
 * the user types them at the desktop.
 *
 * @param field - The field's attributes.
 * @returns `"password"`, `"payment"` or undefined.
 */
export function sensitiveField(field: FormField): "password" | "payment" | undefined {
  const type = (field.type ?? "").toLowerCase();
  const auto = (field.autocomplete ?? "").toLowerCase();
  if (type === "password" || /(current|new)-password|one-time-code/.test(auto)) return "password";
  if (/^cc-|transaction-amount/.test(auto)) return "payment";
  const text = [field.name, field.id, field.label, field.placeholder].filter(Boolean).join(" ");
  if (PAYMENT_WORDS.test(text)) return "payment";
  if (PASSWORD_WORDS.test(text)) return "password";
  return undefined;
}

/**
 * Classifies filling a form field: a password or payment field is HIGH and blocked; any other field is MEDIUM.
 *
 * @param field - The field's attributes.
 * @returns The verdict.
 */
export function classifyField(field: FormField): RiskVerdict {
  const kind = sensitiveField(field);
  return kind
    ? { level: "HIGH", blocked: true, reason: kind === "password" ? "a password field: type it yourself" : "a payment field: type it yourself", parts: [] }
    : { level: "MEDIUM", blocked: false, reason: "fills a form field", parts: [] };
}

/** The longest line a watch shows for an approval. */
export const SUMMARY_MAX = 80;

/**
 * The one line a watch or phone notification shows for an approval: level, then what, cut to 80 characters
 * (counted in code points, so Hebrew and emoji are not split). New lines and long spaces become one space.
 *
 * @param verdict - The classifier's verdict.
 * @param what - What the step does (a command, a file, a field).
 * @returns A line of at most {@link SUMMARY_MAX} characters.
 */
export function approvalSummary(verdict: Pick<RiskVerdict, "level" | "blocked">, what: string): string {
  const head = verdict.blocked ? `${verdict.level} (desktop only): ` : `${verdict.level}: `;
  const line = head + what.replace(/\s+/g, " ").trim();
  const chars = [...line];
  return chars.length <= SUMMARY_MAX ? line : `${chars.slice(0, SUMMARY_MAX - 1).join("")}…`;
}

/** What happened to a remote answer. */
export type NonceResult = "ok" | "unknown" | "replayed" | "expired" | "desktop-only" | "changed";

/** Digest of a call and its target state (keys sorted, so key order does not matter). */
function bindCall(call: unknown): string {
  const canon = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(canon)
      : v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canon(x)]))
      : v;
  return createHash("sha256").update(JSON.stringify(canon(call)) ?? "undefined").digest("hex");
}

/** One approval waiting for a remote answer. */
interface PendingApproval {
  expiresAt: number;
  used: boolean;
  level: RiskLevel;
  blocked: boolean;
  /** Digest of the exact call and its target state, when the approval was bound to one. */
  binding?: string;
}

/** The default time a watch has to answer before the approval falls back to the desktop. */
export const APPROVAL_TTL_MS = 120_000;

/**
 * Single-use nonces for remote approvals. Each approval gets a fresh random nonce; an answer with it is accepted
 * once, before it expires. A replayed, unknown or late answer is refused, and HIGH or blocked steps are never
 * approved remotely: those (and any timeout) fall back to the approval card at the desktop.
 */
export class ApprovalNonces {
  private readonly pending = new Map<string, PendingApproval>();

  /**
   * @param ttlMs - How long a watch has to answer.
   * @param now - The clock (for tests).
   */
  constructor(private readonly ttlMs = APPROVAL_TTL_MS, private readonly now: () => number = Date.now) {}

  /**
   * Issues a nonce for one approval.
   *
   * @param verdict - The step's verdict, so HIGH and blocked steps stay at the desktop.
   * @param call - The exact call (tool, arguments) and its target state (such as the window); the nonce only
   *   works for this same value, so a changed argument or window is refused.
   * @returns The nonce and when it expires (epoch ms).
   */
  issue(verdict: Pick<RiskVerdict, "level" | "blocked">, call?: unknown): { nonce: string; expiresAt: number } {
    this.sweep();
    const nonce = randomBytes(16).toString("base64url");
    const expiresAt = this.now() + this.ttlMs;
    this.pending.set(nonce, { expiresAt, used: false, level: verdict.level, blocked: verdict.blocked, ...(call === undefined ? {} : { binding: bindCall(call) }) });
    return { nonce, expiresAt };
  }

  /**
   * Uses a nonce for a remote answer. It works once: the nonce is spent whether or not it is accepted.
   *
   * @param nonce - The nonce the watch sent back.
   * @param call - The call and target state as they are now; when the approval was bound, they must match.
   * @returns `"ok"` when the remote answer counts; otherwise why it does not (then ask at the desktop).
   */
  consume(nonce: string, call?: unknown): NonceResult {
    const entry = this.pending.get(nonce);
    if (!entry) return "unknown";
    if (entry.used) return "replayed";
    entry.used = true;
    if (this.now() > entry.expiresAt) return "expired";
    if (entry.binding !== undefined && (call === undefined || bindCall(call) !== entry.binding)) return "changed";
    if (entry.blocked || entry.level === "HIGH") return "desktop-only";
    return "ok";
  }

  /**
   * Where an approval should be answered now: on the watch while its nonce is open, at the desktop once it was
   * used, expired, or the step is HIGH.
   *
   * @param nonce - The approval's nonce.
   * @returns `"watch"` or `"desktop"`.
   */
  route(nonce: string): "watch" | "desktop" {
    const entry = this.pending.get(nonce);
    if (!entry || entry.used || entry.blocked || entry.level === "HIGH" || this.now() > entry.expiresAt) return "desktop";
    return "watch";
  }

  /** Forgets nonces that expired more than one TTL ago (a replay of those still reads "unknown", never "ok"). */
  private sweep(): void {
    const cutoff = this.now() - this.ttlMs;
    for (const [nonce, entry] of this.pending) if (entry.expiresAt < cutoff) this.pending.delete(nonce);
  }
}
