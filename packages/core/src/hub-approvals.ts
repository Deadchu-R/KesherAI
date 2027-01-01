/**
 * Approvals answered from the Kesher Cloud hub page (or the phone's Cloud tab): the same effect as the chat's own
 * approval card on this PC. "Approve once" and "Deny" answer the request; "Allow for a while" answers "allow" and, when
 * the card takes that answer, keeps a rule for that chat's tool that ends by itself (as the card's "For 1 hour" does;
 * the session keeps no copy of its own, so the rule's end holds). A sub-agent's
 * step gets a `helper:<tool>` rule (delegate.ts), kept apart from the chat's own rules, as on the card.
 */
import type { AgentSession } from "@kesher/agent";
import { applyControlEdit } from "@kesher/shared";
import type { KesherConfig } from "./config.js";
import { HELPER_RULE } from "./delegate.js";

/** One permission rule, as the config keeps it. */
type PermissionRule = KesherConfig["permissions"][number];

/** The guard's words for a command that always asks (no "for a while" for these, as on the PC's card). */
const DANGER = /^This command .+, so it always needs your approval\.$/;

/**
 * Whether an approval's reason marks a command that always needs the user's approval.
 *
 * @param reason - The request's reason.
 * @returns True for a dangerous command.
 */
export function isDangerousReason(reason: string): boolean {
  return DANGER.test(reason);
}

/** Why-codes of browser/computer asks that are asked every time, in every mode (control-policy.ts). */
const USER_ONLY_WHY = new Set(["sensitive", "always-ask", "js"]);

/**
 * Whether only the user may allow this card, never a connected app (Claude through the hub or the local MCP server):
 * a dangerous command, letting the model use an app on screen, or a browser/computer step that is asked every time
 * (a bank, mail or payment site, an upload, the clipboard, deleting, running JavaScript). A connected app reads the
 * card's text, which can come from a web page, so these stay with the person (security scan 2026-11-27 night).
 *
 * @param a - The card's tool, reason and, for a browser/computer step, its why-codes.
 * @returns True when a connected app may only deny it.
 */
export function userOnlyApproval(a: { tool: string; reason: string; why?: readonly string[] }): boolean {
  return /always needs your approval/i.test(a.reason) || a.tool === "computer_use_app" || !!a.why?.some((w) => USER_ONLY_WHY.has(w));
}

/**
 * The rules after "Allow for a while": a rule for this tool in this chat until `now + minutes`, replacing the same
 * rule (e.g. "for an hour" after "for good"), with rules that already ended dropped. Same as the chat card's route.
 *
 * @param rules - The current rules.
 * @param o - The tool, the chat, how long (minutes, at most a year) and the time now (ms).
 * @returns The new rules.
 */
export function withTimedRule(rules: readonly PermissionRule[], o: { tool: string; conversationId: string; minutes: number; now: number }): PermissionRule[] {
  const minutes = Math.max(1, Math.min(Math.floor(o.minutes), 366 * 24 * 60));
  const rule: PermissionRule = { tool: o.tool, scope: "conversation", conversationId: o.conversationId, createdAt: new Date(o.now).toISOString(), until: new Date(o.now + minutes * 60_000).toISOString() };
  const same = (r: PermissionRule) => r.tool === rule.tool && r.scope === rule.scope && r.conversationId === rule.conversationId && r.modelId === undefined && r.command === undefined;
  return [...rules.filter((r) => !same(r) && !(r.until && Date.parse(r.until) <= o.now)), rule];
}

/** A waiting request as the chat's session keeps it (only what deciding needs). */
export interface WaitingRequest {
  name: string;
  reason: string;
  /** Set for a site-scoped tool (the browser): "Always" there means one site, never "for a while". */
  scope?: string;
  /** Set when a sub-agent asks: its rule is `helper:<tool>`, kept apart from the chat's own rules. */
  helper?: unknown;
}

/**
 * A connected app's Edit of a chat's card (the connector's `approve` `edit`, the MCP server's `kesher_approve`): the
 * one editable field is changed, the gate checks the edited step again with the stricter rules for an app, and it runs
 * once. A refused edit leaves the card waiting.
 *
 * @param session - The chat's session (undefined: the chat is gone).
 * @param requestId - The card.
 * @param edited - The field's new value.
 * @param feedback - Optional note for the model.
 * @returns Whether it was allowed, and a line that says so or why not.
 */
export async function editFromApp(session: Pick<AgentSession, "approveEdited"> | undefined, requestId: string, edited: string, feedback?: string): Promise<{ ok: boolean; text: string }> {
  const r = await session?.approveEdited(requestId, (name, input) => applyControlEdit(name, input, edited), feedback, "app");
  if (!r) return { ok: false, text: "That card is no longer waiting." };
  return r.ok ? { ok: true, text: "Edited and allowed once." } : { ok: false, text: r.why === "gone" ? "That card is no longer waiting." : `Not allowed: ${r.reason} The card still waits.` };
}

/** What answering needs from the app. */
export interface HubApprovalDeps {
  /** The request in its chat, or undefined when the chat or the request is gone. */
  find(conversationId: string, requestId: string): Promise<{ request: WaitingRequest; approve: (decision: "allow" | "always" | "deny") => boolean } | undefined>;
  config: () => Pick<KesherConfig, "permissions">;
  saveConfig: () => Promise<void>;
  now?: () => number;
}

/**
 * Whether "Allow for a while" may apply to a request: not a dangerous command, not limited to one site.
 *
 * @param r - The request.
 * @returns True when a timed rule may be kept for it.
 */
export function allowsForWhile(r: WaitingRequest): boolean {
  return !r.scope && !isDangerousReason(r.reason);
}

/**
 * Answers a chat's approval from the hub. A "for a while" that does not apply (see {@link allowsForWhile}) is
 * answered as "Approve once", never widened.
 *
 * @param d - The app's parts.
 * @param conversationId - The chat.
 * @param requestId - The request.
 * @param decision - Allow or deny.
 * @param forMinutes - "Allow for a while", in minutes (allow only).
 * @returns Whether a waiting request was answered.
 */
export async function answerFromHub(d: HubApprovalDeps, conversationId: string, requestId: string, decision: "allow" | "deny", forMinutes?: number): Promise<boolean> {
  const found = await d.find(conversationId, requestId);
  if (!found) return false;
  if (decision === "allow" && forMinutes && forMinutes > 0 && allowsForWhile(found.request)) {
    // Only an answer the card takes keeps a rule. No await in between, so the rule is in place when the chat goes on.
    if (!found.approve("allow")) return false;
    const cfg = d.config();
    cfg.permissions = withTimedRule(cfg.permissions, { tool: `${found.request.helper ? HELPER_RULE : ""}${found.request.name}`, conversationId, minutes: forMinutes, now: (d.now ?? Date.now)() });
    await d.saveConfig();
    return true;
  }
  return found.approve(decision);
}
