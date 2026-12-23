/**
 * Puts the safety v2 policy (control-policy.ts) in front of every browser_* and computer_* tool of a chat: each call
 * is decided by the rules, the local reviewer (Auto mode) or the user on approval card v2, and every decision goes to
 * the action log. The tools tell the gate where they act through `withControlInfo` (site, app, target, a picture).
 */
import type { AgentTool, GateResult, ToolContext } from "@kesher/agent";
import { controlEditField, type ControlCard } from "@kesher/shared";
import { isFinalTitle, isSensitiveTitle, classifyTakeover, takeoverQuestion, takeoverResult, watchMovedOn } from "./takeover.js";
import { CONTROL_APPROVAL_MS, ControlLog, actionClassOf, controlKindOf, decideControl, hostMatches, sitesInText, type PolicySettings } from "./control-policy.js";
import type { ControlReviewer } from "./control-reviewer.js";
import { isCardLabel } from "./secret-fields.js";
import { userOnlyApproval } from "./hub-approvals.js";
import { HUMAN_YIELD_REASON } from "./human-yield.js";

/** Where a call acts, as its tool knows it. */
export interface ControlTarget {
  /** The site's host, for browser calls. */
  site?: string;
  /** The page's address, or the address to open. */
  url?: string;
  /** The app's process name and its window, for computer calls. */
  app?: string;
  window?: string;
  /** What it acts on, e.g. `button "Send"`. */
  target?: string;
  /** The user already let this chat use the app (computer_use_app): counts as "Always in this app". */
  granted?: boolean;
  /** For typing: how many characters (the reviewer never sees the text). */
  typedChars?: number;
  /** Typing into a password or code field: the tool refuses it and shows the sign-in card, so no approval card first. */
  secretField?: boolean;
  /** Which browser the call goes to (the take-over card names it). */
  browser?: "pane" | "chrome";
  /** Reads where the user is now (the tab's address, or the window title in front), for the take-over auto-continue. */
  peek?: () => Promise<string | undefined>;
  /** Whether the control the call acts on is still shown, for a final button whose page or window keeps its name; undefined when unknown. */
  present?: () => Promise<boolean | undefined>;
  /** The number (1, 2, 3…) of the monitor the window in front is on; undefined with one monitor (only asked for a take-over card). */
  monitor?: () => Promise<number | undefined>;
  /** A PNG of the target cut from a screenshot, for the card (only made when the card is shown). */
  crop?: () => Promise<Buffer | undefined>;
  /** Computer calls: whether the person used the mouse or keyboard since the agent's last input (human-yield.ts). */
  human?: () => Promise<boolean>;
  /** Computer calls: the person answered the yield card; their next moments of input are not a new take-over. */
  humanResume?: () => void;
}

const INFO = Symbol("controlInfo");
type WithInfo = AgentTool & { [INFO]?: (input: Record<string, unknown>, ctx: ToolContext) => Promise<ControlTarget> };

/**
 * Lets a tool tell the gate where a call acts (kept through `{ ...tool }` copies).
 *
 * @param tool - The tool.
 * @param info - Finds the site or app, the target and its picture for one call.
 * @returns The same tool.
 */
export function withControlInfo<T extends AgentTool>(tool: T, info: (input: Record<string, unknown>, ctx: ToolContext) => Promise<ControlTarget>): T {
  (tool as WithInfo)[INFO] = info;
  return tool;
}

/** What the gate needs from the chat. */
export interface ControlGateDeps {
  /** The chat's id (the action log). */
  chatId: string;
  /** The owner's settings, read on every call. */
  settings(): PolicySettings;
  /** The local reviewer for Auto mode, or undefined when there is no local model. */
  reviewer(): ControlReviewer | undefined;
  /** The action log. */
  log: ControlLog;
  /** Sites the user approved in this chat (the origin gate's task sites, with the ones they wrote). */
  sites: Set<string>;
  /** Keeps the card's picture as an asset; its id. */
  saveCrop?(png: Buffer): Promise<string>;
}

/** The host of an address, or undefined when it is not one. */
function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname || undefined;
  } catch {
    return undefined;
  }
}

/** Short words for what a tool does, for the card ("click", "type"…); the card says them in the user's language. */
export function verbOf(tool: string): string {
  return tool.replace(/^(browser|computer)_/, "").replace(/_/g, " ");
}

/**
 * Gives every browser and computer tool in a list the safety v2 gate; other tools are returned as they are.
 *
 * @param tools - The chat's tools.
 * @param d - The chat's settings, reviewer, log and sites.
 */
export function gateControlTools(tools: AgentTool[], d: ControlGateDeps): AgentTool[] {
  return tools.map((t) => {
    const kind = controlKindOf(t.spec.name);
    if (!kind) return t;
    const info = (t as WithInfo)[INFO];
    const gate = async (input: Record<string, unknown>, ctx: ToolContext, gi: Parameters<NonNullable<AgentTool["gate"]>>[2]): Promise<GateResult> => {
      const where: ControlTarget = (await info?.(input, ctx).catch(() => undefined)) ?? {};
      if (where.secretField) return { action: "allow", reason: "Nothing is typed: the tool refuses password and code fields and asks the user to sign in." };
      const site = where.site ?? (gi.scope?.startsWith("site:") ? gi.scope.slice(5) : undefined);
      const app = where.app;
      const s = d.settings();
      const action = actionClassOf(t.spec.name, input);
      const namedSites = sitesInText(gi.asked);
      const taskSites = [...new Set([...namedSites, ...d.sites])];
      const mustAsk = t.askFirst?.(input);
      const always = gi.always || where.granted === true;
      // The person took the mouse or keyboard during the run (r-20261201-216): this step does not run; the chat shows
      // "Waiting for you to take over" until they press Continue, instead of fighting them for the cursor.
      if (kind === "computer" && action !== "read" && where.human && (await where.human().catch(() => false))) {
        const hy = { kind: "human" as const, reason: HUMAN_YIELD_REASON, desktop: true as const };
        const label = app ?? "this computer";
        const answer = ctx.handOver ? await ctx.handOver(takeoverQuestion(hy, label), { wall: "login", site: label, browser: "pane", takeover: "human", ...(app ? { app } : {}) }).catch(() => "cancel") : undefined;
        where.humanResume?.();
        d.log.add({ chatId: d.chatId, ...(gi.helper ? { helper: gi.helper } : {}), kind, tool: t.spec.name, decision: "deny", by: "policy", reason: `Take-over: ${HUMAN_YIELD_REASON}${answer === undefined ? "" : ` (${answer})`}` });
        return { action: "deny", reason: takeoverResult(hy, answer) };
      }
      const dec = decideControl({ kind, tool: t.spec.name, action, ...(site ? { site } : {}), ...(where.url ? { url: where.url } : {}), ...(app ? { app } : {}), ...(gi.helper ? { helper: gi.helper } : {}), always, taskSites, namedSites, ...(mustAsk ? { mustAsk } : {}), plan: gi.plan, ...(where.target ? { target: where.target } : {}), ...(where.window ? { window: where.window } : {}), ...(typeof input.keys === "string" ? { keys: input.keys } : {}), ...(kind === "computer" && typeof input.text === "string" ? { text: input.text } : {}), ...(kind === "computer" && typeof input.action === "string" ? { verb: input.action } : {}) }, s);
      const entry = { chatId: d.chatId, ...(gi.helper ? { helper: gi.helper } : {}), kind, tool: t.spec.name, ...(site ? { site } : {}), ...(app ? { app } : {}), ...(where.target ? { target: where.target } : {}) };
      // Reading is not logged as a decision (the activity strip has it); everything else is.
      if (dec.action === "allow") {
        if (action !== "read") d.log.add({ ...entry, decision: "allow", by: dec.why[0] === "always" ? "always" : dec.why[0] === "skip" ? "skip" : "policy", reason: dec.reason });
        return { action: "allow", reason: dec.reason };
      }
      if (dec.action === "deny") {
        d.log.add({ ...entry, decision: "deny", by: "policy", reason: dec.reason });
        return { action: "deny", reason: dec.reason };
      }
      if (dec.action === "takeover" && dec.takeover) {
        // Take-over: the command never runs. The chat shows "Waiting for you to take over" and waits for Continue.
        const t = { kind: dec.takeover, reason: dec.reason, ...(kind === "computer" ? { desktop: true as const } : {}) };
        const step = where.target?.replace(/\s*\(ref [^)]*\)$/, "").slice(0, 160);
        // Auto-continue: when the page (or the window) moves on by itself, the card resolves as continued.
        const from = kind === "computer" ? where.window : where.url;
        const watch = where.peek && from ? (sig: AbortSignal) => watchMovedOn(where.peek!, from, (now) => (kind === "computer" ? isSensitiveTitle(now) || isFinalTitle(now) : !!classifyTakeover({ tool: "browser_click", url: now })), sig, undefined, dec.takeover === "submit" ? where.present : undefined) : undefined;
        const monitor = kind === "computer" ? await where.monitor?.().catch(() => undefined) : undefined;
        const answer = ctx.handOver ? await ctx.handOver(takeoverQuestion(t, site ?? app ?? "this page", monitor), { wall: "login", site: site ?? app ?? "", browser: where.browser ?? "pane", takeover: dec.takeover, ...(step ? { step } : {}), ...(kind === "computer" && app ? { app } : {}), ...(monitor ? { monitor } : {}) }, watch).catch(() => "cancel") : undefined;
        d.log.add({ ...entry, decision: "deny", by: "policy", reason: `Take-over: ${dec.reason}${answer === undefined ? "" : ` (${answer})`}` });
        return { action: "deny", reason: takeoverResult(t, answer) };
      }
      let reason = dec.reason;
      const why = [...dec.why];
      if (dec.action === "review") {
        const reviewer = d.reviewer();
        const r = reviewer
          ? await reviewer({ asked: gi.asked, ...(gi.helper ? { helper: gi.helper } : {}), kind, tool: t.spec.name, ...(where.target ? { target: where.target } : {}), ...(site ? { site } : {}), ...(app ? { app } : {}), ...(where.typedChars !== undefined ? { typedChars: where.typedChars } : {}) }, ctx.signal).catch(() => undefined)
          : undefined;
        if (r?.allow) {
          d.log.add({ ...entry, decision: "allow", by: "reviewer", reason: r.reason });
          return { action: "allow", reason: r.reason, note: `✓ Approved by the local reviewer: ${verbOf(t.spec.name)}${where.target ? ` ${where.target}` : ""}${site ? ` on ${site}` : app ? ` in ${app}` : ""}${r.reason ? ` (${r.reason})` : ""}` };
        }
        reason = r ? `The local reviewer left it to you: ${r.reason || "unsure"}.` : "No local model to review it, so you decide.";
      }
      let crop: string | undefined;
      if (where.crop && d.saveCrop) {
        const png = await where.crop().catch(() => undefined);
        if (png?.length) crop = await d.saveCrop(png).catch(() => undefined);
      }
      // "Edit" (approval card v2): only the chat's own actions; a helper's card is relayed from its own session.
      const editField = gi.helper ? undefined : controlEditField(t.spec.name, input);
      const control: ControlCard = {
        kind,
        verb: verbOf(t.spec.name),
        ...(site ? { site } : {}),
        ...(app ? { app } : {}),
        ...(where.window ? { window: where.window.slice(0, 120) } : {}),
        ...(where.target ? { target: where.target.slice(0, 160) } : {}),
        ...(crop ? { crop } : {}),
        why,
        ...(dec.sensitive ? { sensitive: dec.sensitive } : {}),
        expiresAt: new Date(Date.now() + CONTROL_APPROVAL_MS).toISOString(),
        ...(editField ? { editField } : {}),
        // A card number, CVV or expiry field: the tool refuses it after any answer, so the card says so up front.
        ...(where.target && isCardLabel(where.target) ? { secret: "card" as const } : {}),
      };
      /**
       * The owner's edit, checked by the same policy as the agent's own call (never as "Always"): a rule that blocks
       * it refuses it, and an edit that moves to a sensitive site the card was not about is refused too (that needs
       * its own card, with the phone's number match). Both answers are logged with what was changed. A connected
       * app's edit (`by` "app") is also refused when the edited step is one only the user may allow, and the site it
       * opens does not join the task's sites.
       */
      const recheck = async (edited: Record<string, unknown>, summary: string, by: "user" | "app" = "user"): Promise<{ action: "allow" | "deny"; reason: string }> => {
        const w: ControlTarget = (await info?.(edited, ctx).catch(() => undefined)) ?? {};
        const url = typeof edited.url === "string" ? edited.url : where.url;
        const site2 = w.site ?? (editField === "url" && url ? hostOf(url) : site);
        const mustAsk2 = t.askFirst?.(edited);
        const dec2 = decideControl({ kind, tool: t.spec.name, action: actionClassOf(t.spec.name, edited), ...(site2 ? { site: site2 } : {}), ...(url ? { url } : {}), ...(app ? { app } : {}), always: false, taskSites, namedSites, ...(mustAsk2 ? { mustAsk: mustAsk2 } : {}), plan: gi.plan, ...(w.target ? { target: w.target } : {}), ...(w.window ? { window: w.window } : {}), ...(typeof edited.keys === "string" ? { keys: edited.keys } : {}), ...(kind === "computer" && typeof edited.text === "string" ? { text: edited.text } : {}), ...(kind === "computer" && typeof edited.action === "string" ? { verb: edited.action } : {}) }, d.settings());
        const entry2 = { ...entry, ...(site2 ? { site: site2 } : {}), ...(w.target ? { target: w.target } : {}), edited: summary };
        const refused = dec2.action === "deny" ? dec2.reason : dec2.action === "takeover" ? `${dec2.reason} Do this step yourself in the browser.` : dec2.sensitive && !dec.sensitive ? "The edited action is on a sensitive site: deny this one and let the agent ask for it on its own card." : by === "app" && userOnlyApproval({ tool: t.spec.name, reason: dec2.reason, why: dec2.why }) ? "The edited action is one only the user may allow, in KesherAI." : undefined;
        if (refused) {
          d.log.add({ ...entry2, decision: "deny", by: "policy", reason: refused });
          return { action: "deny", reason: refused };
        }
        const reason = by === "app" ? "Edited by a connected app you let answer cards, then allowed once." : "Edited by you, then allowed once.";
        d.log.add({ ...entry2, decision: "allow", by: "user", reason });
        if (by === "user" && site2 && kind === "browser" && !dec2.sensitive && ![...d.sites].some((x) => hostMatches(site2, x))) d.sites.add(site2);
        return { action: "allow", reason };
      };
      return {
        action: "ask",
        reason,
        // "Always in this app" is computer_use_app's grant (asked once per app), never a whole computer tool.
        noAlways: dec.noAlways || (kind === "computer" && t.spec.name !== "computer_use_app"),
        control,
        timeoutMs: CONTROL_APPROVAL_MS,
        ...(editField ? { recheck } : {}),
        decided: (decision, by) => {
          d.log.add({ ...entry, decision, by, reason });
          // A site the user let it act on or open joins the task's sites, so the origin gate stops asking for it.
          if ((decision === "allow" || decision === "always") && site && kind === "browser" && !dec.sensitive && ![...d.sites].some((x) => hostMatches(site, x))) d.sites.add(site);
        },
      };
    };
    return { ...t, gate };
  });
}
