// Hybrid WebMCP + 127.0.0.1 tool bridge: a page that offers WebMCP tools (navigator.modelContext) is driven
// through them; other pages through the usual browser bridge. Both paths only take callers on 127.0.0.1 with the
// bridge key, and neither ever fills a password, one-time code or payment card field.
import { timingSafeEqual } from "node:crypto";
import { secretFieldKind } from "./browser-signin.js";

/** Where a UI action comes from: KesherAI's built-in browser pane or the Alt+K browser extension. */
export type WebMcpSource = "browser" | "extension";

/** What a caller of the bridge sent along, for {@link loopbackAuth}. */
export interface BridgeCaller {
  /** The socket's remote address. */
  remoteAddress?: string;
  /** The Host header (a DNS-rebinding page sends its own name here). */
  host?: string;
  /** The Origin header, when there is one. */
  origin?: string;
  /** The bridge key the caller gave. */
  key?: string;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * Checks a bridge caller: only this computer (127.0.0.1), a 127.0.0.1/localhost Host, no web-page origin (only
 * the extension's or KesherAI's own), and the right key (compared in constant time).
 *
 * @param c - The caller.
 * @param expectedKey - The bridge key (empty refuses everyone).
 * @returns undefined when allowed, else the reason.
 */
export function loopbackAuth(c: BridgeCaller, expectedKey: string): string | undefined {
  if (!c.remoteAddress || !LOOPBACK.has(c.remoteAddress)) return "not-local";
  const host = (c.host ?? "").replace(/:\d+$/, "").toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") return "bad-host";
  if (c.origin && !/^(chrome-extension|moz-extension|safari-web-extension):\/\//i.test(c.origin) && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(c.origin)) return "bad-origin";
  const want = Buffer.from(expectedKey);
  const got = Buffer.from(c.key ?? "");
  if (!want.length || got.length !== want.length || !timingSafeEqual(got, want)) return "wrong-key";
  return undefined;
}

/** A form field as the page describes it (all optional). */
export interface FieldInfo {
  type?: string;
  autocomplete?: string;
  name?: string;
  id?: string;
  label?: string;
  inputmode?: string;
  /** The text about to be typed, for the card-number check. */
  value?: string;
}

const CARD_WORDS = /(card.?num|cc.?num|credit.?card|debit.?card|cardnumber|\bpan\b|cvv|cvc|csc|security.?code|exp(iry|iration)?.?(date|month|year)|iban|מספר.?כרטיס|כרטיס.?אשראי|תוקף)/i;
const SECRET_WORDS = /(password|passwd|passcode|\bpin\b|one.?time|\botp\b|2fa|mfa|verification.?code|סיסמ|קוד.?אימות)/i;

/**
 * Luhn check: a 13-19 digit number that passes it is treated as a card number, whatever the field says.
 *
 * @param text - The text to check (spaces and dashes are ignored).
 */
export function looksLikeCard(text: string): boolean {
  const d = text.replace(/[\s-]/g, "");
  if (!/^\d{13,19}$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
    sum += n;
  }
  return sum % 10 === 0;
}

/**
 * The password/card-field guardrail: why a field must not be filled by the agent, or undefined when it may.
 *
 * @param f - The field.
 * @returns "password" (passwords, PINs, one-time codes), "card" (payment card fields or a card number), or undefined.
 */
export function blockedField(f: FieldInfo): "password" | "card" | undefined {
  const type = (f.type ?? "").toLowerCase();
  const ac = (f.autocomplete ?? "").toLowerCase();
  // "user_pin", "card-cvv": separators become spaces so word edges match.
  const words = [f.name, f.id, f.label].filter(Boolean).join(" ").replace(/[_-]+/g, " ");
  // The same password/code check browser_type uses (browser-signin.ts), plus type, autocomplete and name words.
  if (type === "password" || /current-password|new-password|one-time-code/.test(ac) || SECRET_WORDS.test(words) || secretFieldKind(f.label)) return "password";
  if (/\bcc-/.test(ac) || CARD_WORDS.test(words) || (f.value !== undefined && looksLikeCard(f.value))) return "card";
  return undefined;
}

/** A tool the page offers through WebMCP. */
export interface WebMcpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

/**
 * Reads the page's answer to "webmcp-list" (untrusted: the page wrote it) into at most 100 tools.
 *
 * @param raw - What the pane or the extension returned.
 */
export function webMcpToolsOf(raw: unknown): WebMcpTool[] {
  if (!Array.isArray(raw)) return [];
  const out: WebMcpTool[] = [];
  for (const t of raw.slice(0, 100)) {
    if (!t || typeof t !== "object" || typeof (t as { name?: unknown }).name !== "string") continue;
    const { name, description, inputSchema } = t as { name: string; description?: unknown; inputSchema?: unknown };
    let schema: Record<string, unknown> | undefined;
    try {
      const s = typeof inputSchema === "string" ? (JSON.parse(inputSchema) as unknown) : inputSchema;
      if (s && typeof s === "object" && !Array.isArray(s)) schema = s as Record<string, unknown>;
    } catch {
      schema = undefined;
    }
    out.push({ name: name.slice(0, 100), ...(typeof description === "string" ? { description: description.slice(0, 1000) } : {}), ...(schema ? { inputSchema: schema } : {}) });
  }
  return out;
}

/** A UI action to route. */
export interface UiAction {
  source: WebMcpSource;
  /** The WebMCP tool name, or the bridge action ("click", "type"). */
  action: string;
  args: Record<string, unknown>;
  /** The field the action types into, when it types. */
  field?: FieldInfo;
}

/** Where an action goes: the page's WebMCP tool, the browser bridge, or nowhere (blocked). */
export type Route = { via: "webmcp"; tool: WebMcpTool } | { via: "bridge" } | { via: "blocked"; reason: string };

/** Argument names whose values are typed into a page (checked for card numbers and secret names). */
const TEXT_ARGS = /^(text|value|input|query|content|password|pass|pin|otp|code|card|cardNumber|cvv|cvc)$/i;

/**
 * Routes one UI action: blocked when it would fill a password or card field (or its arguments carry a card
 * number or a password-named value), to the page's own WebMCP tool when it offers one by that name, else to the
 * 127.0.0.1 bridge.
 *
 * @param a - The action.
 * @param pageTools - The WebMCP tools the page offers now (empty when it offers none).
 * @returns The route.
 */
export function routeUiAction(a: UiAction, pageTools: WebMcpTool[]): Route {
  const field = a.field ? blockedField(a.field) : undefined;
  if (field) return { via: "blocked", reason: field === "password" ? "KesherAI never types passwords or codes; the user signs in themselves." : "KesherAI never types payment card details; the user enters them themselves." };
  for (const [k, v] of Object.entries(a.args)) {
    if (typeof v !== "string" || !TEXT_ARGS.test(k)) continue;
    const hit = blockedField({ name: k, value: v });
    if (hit) return { via: "blocked", reason: hit === "password" ? "KesherAI never types passwords or codes; the user signs in themselves." : "KesherAI never types payment card details; the user enters them themselves." };
  }
  const tool = pageTools.find((t) => t.name === a.action);
  if (tool) {
    // A page tool whose own name or description is about passwords or payment cards is not called either.
    const about = blockedField({ name: tool.name, label: tool.description });
    if (about) return { via: "blocked", reason: `The page's tool "${tool.name}" handles ${about === "card" ? "payment cards" : "passwords"}; the user does that themselves.` };
    return { via: "webmcp", tool };
  }
  return { via: "bridge" };
}
