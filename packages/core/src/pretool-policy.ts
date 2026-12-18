/**
 * The deterministic PreToolUse gate (task r-20261205-203): one pure decision before every tool call, no model in it.
 *
 * - **Hard blocks first:** typing into a password, one-time-code or payment-card field (secret-fields.ts), or typing
 *   a card number anywhere (a Luhn-valid 13-19 digit run), is refused, whatever the mode or the approval.
 * - **Gated kinds:** writes (files), shell (commands, builds) and browser/computer control need the user. An approval
 *   counts only when the server verified it: a click at this computer's card, or a remote answer whose signed
 *   challenge passed the {@link ApprovalBroker} (`"ok"`). Anything else the broker said is a denial.
 * - **Lanes:** a foreground call (the chat the user watches) asks; a background call (self-work, helpers, schedules)
 *   never pops a card by itself: it is deferred to the foreground queue ({@link LaneQueue}) and waits there.
 */
import type { PermissionMode, ToolRisk } from "@kesher/shared";
import type { BrokerResult } from "./approval-broker.js";
import { secretFieldOf, secretFieldRefusal, type FieldFacts, type SecretFieldKind } from "./secret-fields.js";

/** Where a call runs: the chat the user watches, or work in the background. */
export type ToolLane = "foreground" | "background";

/** What the gate sorts tools into. */
export type ToolKind = "read" | "write" | "shell" | "browser";

/** An approval the server has seen: a click at this computer, or a remote answer and the broker's check of it. */
export type VerifiedApproval = { source: "desktop" } | { source: "remote"; result: BrokerResult };

/** One tool call, as the gate sees it. */
export interface PreToolUseCall {
  tool: string;
  input: Record<string, unknown>;
  /** The tool's declared risk, when it has one. */
  risk?: ToolRisk;
  lane: ToolLane;
  mode: PermissionMode;
  /** The field a browser/computer step types into (its tag, attributes, label), when known. */
  field?: FieldFacts;
  /** The user's answer to this call's card, if one was given. */
  approval?: VerifiedApproval;
  /** "Always" already covers this tool (and site) for this chat. */
  always?: boolean;
}

/** The gate's answer. `hard` denials are never offered for approval. */
export type PreToolUseDecision =
  | { action: "allow"; kind: ToolKind }
  | { action: "ask"; kind: ToolKind; reason: string }
  | { action: "defer"; kind: ToolKind; reason: string }
  | { action: "deny"; kind: ToolKind; reason: string; hard: boolean };

const SHELL_TOOLS = /^(?:run_command|run_shell|shell|bash|powershell|build_executable|install_tool|exec|terminal)(?:_|$)/;
const BROWSER_TOOLS = /^(?:browser|computer|desktop|uia|cdp|web_(?:click|type|fill))(?:_|$)/;
const WRITE_TOOLS = /^(?:write_file|edit_file|multi_edit|delete_file|move_file|rename_file|create_file|apply_patch|patch_file)$/;
/** Tools that type text into a field. */
const TYPING_TOOLS = /(?:^|_)(?:type|fill|input|set_value|send_keys|keys)(?:_|$)/;

/**
 * The kind of a tool, from its name first and its declared risk second.
 *
 * @param tool - The tool's name.
 * @param risk - Its declared risk, if any.
 * @returns read, write, shell or browser.
 */
export function toolKindOf(tool: string, risk?: ToolRisk): ToolKind {
  const t = tool.toLowerCase();
  if (SHELL_TOOLS.test(t)) return "shell";
  if (BROWSER_TOOLS.test(t)) return "browser";
  if (WRITE_TOOLS.test(t)) return "write";
  if (risk === "exec") return "shell";
  if (risk === "write") return "write";
  return "read";
}

/**
 * Whether a text holds a payment-card number: 13-19 digits (spaces or dashes between them allowed) that pass Luhn.
 *
 * @param text - The text to be typed.
 * @returns True when a card number is in it.
 */
export function hasCardNumber(text: string): boolean {
  for (const m of text.matchAll(/(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length < 13 || digits.length > 19) continue;
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let d = digits.charCodeAt(digits.length - 1 - i) - 48;
      if (i % 2 === 1) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}

/** The text a typing step would enter (the usual input keys of the browser and computer tools). */
function typedText(input: Record<string, unknown>): string {
  return ["text", "value", "keys", "content"].map((k) => input[k]).filter((v): v is string => typeof v === "string").join("\n");
}

/** Field facts a tool input may carry itself (a snapshot's label, an element's attributes). */
function fieldOfInput(input: Record<string, unknown>): FieldFacts | undefined {
  const label = typeof input.label === "string" ? input.label : typeof input.element === "string" ? input.element : undefined;
  const attrs = input.attrs && typeof input.attrs === "object" ? (input.attrs as Record<string, string | undefined>) : undefined;
  return label || attrs ? { label, attrs } : undefined;
}

/**
 * The PreToolUse decision for one call. Pure and deterministic: the same call always gets the same answer.
 *
 * @param c - The call, its lane, the chat's mode and any verified approval.
 * @returns allow, ask (foreground), defer (background) or deny (`hard` for secret fields).
 */
export function preToolUse(c: PreToolUseCall): PreToolUseDecision {
  const kind = toolKindOf(c.tool, c.risk);
  const typing = kind === "browser" && TYPING_TOOLS.test(c.tool.toLowerCase());
  if (typing) {
    const secret: SecretFieldKind | undefined = secretFieldOf(c.field ?? fieldOfInput(c.input) ?? {});
    if (secret) return { action: "deny", kind, reason: secretFieldRefusal(secret, "write"), hard: true };
    if (hasCardNumber(typedText(c.input))) return { action: "deny", kind, reason: secretFieldRefusal("card", "write"), hard: true };
  }
  if (kind === "read") return { action: "allow", kind };
  if (c.mode === "plan") return { action: "deny", kind, reason: "Plan mode: nothing is changed or run until the plan is approved.", hard: false };
  if (c.approval) {
    if (c.approval.source === "desktop" || c.approval.result === "ok") return { action: "allow", kind };
    return { action: "deny", kind, reason: `The approval did not check out (${c.approval.result}).`, hard: false };
  }
  // "Always" on a site holds for the chat the user watches; background work on a site asks again.
  if (c.always && (kind !== "browser" || c.lane === "foreground")) return { action: "allow", kind };
  if (kind === "write" && (c.mode === "auto-edit" || c.mode === "auto")) return { action: "allow", kind };
  if (kind === "shell" && c.mode === "auto") return { action: "allow", kind };
  const reason = kind === "shell" ? "Runs a command on this computer." : kind === "browser" ? "Acts in the browser or on the screen." : "Changes files.";
  if (c.lane === "background") return { action: "defer", kind, reason: `${reason} Waiting for the user in the foreground queue.` };
  return { action: "ask", kind, reason };
}

/**
 * Two queues, foreground first: the next item is the oldest foreground one, then the oldest background one. A
 * deferred background call is {@link promote}d so its card waits with the user's own work.
 */
export class LaneQueue<T extends { id: string }> {
  private readonly lanes: Record<ToolLane, T[]> = { foreground: [], background: [] };

  /** Adds an item at the end of its lane. */
  push(item: T, lane: ToolLane): void {
    this.lanes[lane].push(item);
  }

  /** Takes the next item (foreground first), or undefined when both are empty. */
  next(): { item: T; lane: ToolLane } | undefined {
    for (const lane of ["foreground", "background"] as const) {
      const item = this.lanes[lane].shift();
      if (item) return { item, lane };
    }
    return undefined;
  }

  /**
   * Moves a background item to the end of the foreground lane.
   *
   * @returns False when no background item has this id.
   */
  promote(id: string): boolean {
    const i = this.lanes.background.findIndex((x) => x.id === id);
    if (i < 0) return false;
    this.lanes.foreground.push(...this.lanes.background.splice(i, 1));
    return true;
  }

  /** Removes an item from either lane. */
  remove(id: string): boolean {
    for (const lane of ["foreground", "background"] as const) {
      const i = this.lanes[lane].findIndex((x) => x.id === id);
      if (i >= 0) {
        this.lanes[lane].splice(i, 1);
        return true;
      }
    }
    return false;
  }

  /** How many items wait in each lane. */
  sizes(): Record<ToolLane, number> {
    return { foreground: this.lanes.foreground.length, background: this.lanes.background.length };
  }
}
