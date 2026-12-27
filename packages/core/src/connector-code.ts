/**
 * `kesher_add_code` on the PC: turns Claude's code-task request into the same task the Tasks page's "+ Task" makes
 * (TaskInbox.add, then parseTaskFile), after the checks only the PC can make: every allowed path must lie inside the
 * inbox settings' allowed paths and outside its forbidden ones (and not be a secret file), and a task meant for the
 * Gemini code chat (`gemini-code`) must be eligible for it (chat-code.ts `chatCodeEligible`, the function
 * `kesher_next_code` uses), or it is refused instead of queued.
 *
 * Pure: no files, no inbox. The desk (hub-connector.ts) calls it with the settings' paths.
 */
import type { ConnectorQuery, InboxSettings } from "@kesher/shared";
import { CODE_LIMITS } from "@kesher/shared";
import { chatCodeEligible } from "./chat-code.js";
import { matchesAny } from "./inbox-policy.js";

/** The settings the plan reads. */
export type CodeLimits = Pick<InboxSettings, "allowedPaths" | "forbiddenPaths">;

/** What the inbox's `add` takes for a connector code task. */
export interface CodeAddInput {
  title: string;
  goal: string;
  executor: string;
  kind: "code";
  risk: "low" | "medium" | "high";
  check?: string;
  paths?: string[];
  maxFiles: number;
}

/** The plan: refused with a reason, or the task to add and what the Gemini code chat will do with it. */
export type CodePlan = { ok: false; text: string } | { ok: true; input: CodeAddInput; gemini: { eligible: true } | { eligible: false; why: string } };

/** A path or glob as a concrete path to test against the settings' globs (`*` runs become `x`). */
const probe = (p: string): string => p.replace(/\*+/g, "x");

/** The default number of files a task may change (the inbox's own default). */
const DEFAULT_MAX_FILES = 15;

/**
 * The limits a hub code task is checked against: the inbox's saved lists only. While no allowed list is saved, a task
 * that names paths is refused (detected or standing paths do not count here).
 *
 * @param inbox - The task inbox's saved settings.
 */
export function codeLimitsOf(inbox: { allowedPaths?: string[]; forbiddenPaths?: string[] }): CodeLimits {
  return { allowedPaths: inbox.allowedPaths ?? [], forbiddenPaths: inbox.forbiddenPaths ?? [] };
}

/**
 * Plans a `kesher_add_code` request.
 *
 * @param q - The checked query (`op: "add"`, `kind: "code"`).
 * @param limits - The task inbox settings' allowed and forbidden paths.
 * @returns The task to add and its Gemini code chat eligibility, or a refusal in words (nothing is queued).
 */
export function planCodeTask(q: ConnectorQuery, limits: CodeLimits): CodePlan {
  const paths = q.paths ?? [];
  for (const p of paths) {
    if (matchesAny(probe(p), limits.forbiddenPaths) || /(^|\/)\.env|\.(pem|key)$/i.test(p)) return { ok: false, text: `The path "${p}" is a forbidden path in KesherAI's task inbox settings, so no task may change it.` };
    if (!matchesAny(probe(p), limits.allowedPaths)) return { ok: false, text: `The path "${p}" is outside the task inbox's allowed paths (${limits.allowedPaths.join(", ").slice(0, 200)}).` };
  }
  const risk = q.risk === "low" ? "low" : q.risk === "high" ? "high" : "medium";
  const maxFiles = q.maxFiles ?? DEFAULT_MAX_FILES;
  const title = q.title ?? "";
  const goal = q.goal ?? title;
  const executor = q.executor ?? "auto";
  const input: CodeAddInput = { title, goal, executor, kind: "code", risk, ...(q.check ? { check: q.check } : {}), ...(paths.length ? { paths } : {}), maxFiles };
  const el = chatCodeEligible({ id: "draft", title, goal, kind: "code", status: "waiting", risk, allowedPaths: paths.length ? paths : limits.allowedPaths, forbiddenPaths: limits.forbiddenPaths, maxFiles, check: q.check ?? "" });
  if (executor === "gemini-code" && !el.ok) return { ok: false, text: `Not queued: this task is not eligible for the Gemini code chat (${el.why}). Change the task (risk low, at most ${CODE_LIMITS.maxFiles} files, narrow paths, no security or private-data topics) or pick another executor.` };
  return { ok: true, input, gemini: el.ok ? { eligible: true } : { eligible: false, why: el.why } };
}

/**
 * The sentence the tool answers with about the Gemini code chat.
 *
 * @param g - The plan's `gemini` part.
 * @param executor - Who was asked to do the task.
 */
export function geminiNote(g: { eligible: true } | { eligible: false; why: string }, executor: string): string {
  if (g.eligible) return executor === "gemini-code" ? "Eligible for the Gemini code chat: a chat agent takes it with kesher_next_code and answers with kesher_submit_code." : "Eligible for the Gemini code chat (executor gemini-code, via kesher_next_code and kesher_submit_code); it runs on the executor you chose.";
  return `Not eligible for the Gemini code chat: ${g.why}.`;
}
