import { createHash } from "node:crypto";
import type { McpTool } from "./mcp.js";

/**
 * MCP tool-list pinning and description cleaning (r-20261201-64, against "rug pull" and tool poisoning):
 * - each installed server's tool list (names, descriptions, input schemas) is pinned by SHA-256 when the user first
 *   approves it (adding the server is that approval; the first list read is pinned);
 * - when a later list differs from the pin, the server's tools are blocked (not offered to the model, calls refused)
 *   until the user approves the new list in Settings › Connectors;
 * - Unicode tag characters (U+E0000–U+E007F, invisible "ASCII smuggling") and other invisible characters are removed
 *   from every description before it reaches the model.
 */

/**
 * Invisible characters a description may hide instructions in: Unicode tags (U+E0000–U+E007F), zero-width and
 * direction marks (U+200B–U+200F, U+202A–U+202E, U+2060–U+2064, U+2066–U+2069), the soft hyphen, the Mongolian vowel
 * separator, the byte-order mark, variation selectors (U+FE00–U+FE0F, U+E0100–U+E01EF) and control characters other
 * than tab and newline. Built from code points: they are invisible in source.
 */
const INVISIBLE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0xe0000, 0xe007f],
  [0xe0100, 0xe01ef],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x2069],
  [0x00ad, 0x00ad],
  [0x180e, 0x180e],
  [0xfeff, 0xfeff],
  [0xfe00, 0xfe0f],
  [0x0000, 0x0008],
  [0x000b, 0x001f],
  [0x007f, 0x009f],
];

/** Whether a code point is one of {@link INVISIBLE_RANGES}. */
function invisible(cp: number): boolean {
  return INVISIBLE_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi);
}

/** Unicode tag characters only (U+E0000–U+E007F): text written in them is hidden on screen but read by a model. */
const TAGS = /[\u{E0000}-\u{E007F}]/u;

/**
 * Removes Unicode tag characters and other invisible characters from text bound for the model (tabs and newlines stay).
 *
 * @param text - A tool's description or title.
 * @returns The text without them.
 */
export function stripInvisible(text: string): string {
  let out = "";
  for (const ch of text) if (!invisible(ch.codePointAt(0)!)) out += ch;
  return out;
}

/** Every Unicode tag character, for {@link stripTagChars}. */
const TAGS_ALL = /[\u{E0000}-\u{E007F}]/gu;

/**
 * Removes only Unicode tag characters (U+E0000–U+E007F) from a tool's result before the model reads it: hidden
 * "ASCII smuggling" in returned text. Other characters stay (a result's zero-width joiners keep emoji whole).
 *
 * @param text - Text a tool returned.
 * @returns The text without tag characters.
 */
export function stripTagChars(text: string): string {
  return TAGS.test(text) ? text.replace(TAGS_ALL, "") : text;
}

/**
 * Whether text holds Unicode tag characters (hidden "ASCII smuggling"): a sign of a poisoned tool.
 *
 * @param text - The text.
 */
export function hasTagChars(text: string): boolean {
  return TAGS.test(text);
}

/**
 * A copy of a tool's input schema with every `description` and `title` string cleaned ({@link stripInvisible}): the
 * schema reaches the model too.
 *
 * @param schema - The schema as the server listed it.
 * @param depth - How deep it is (a schema nested deeper than 32 levels is cut there).
 * @returns The cleaned schema.
 */
export function cleanSchema<T>(schema: T, depth = 0): T {
  if (depth > 32 || schema === null || typeof schema !== "object") return schema;
  if (Array.isArray(schema)) return schema.map((x) => cleanSchema(x, depth + 1)) as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) out[k] = (k === "description" || k === "title") && typeof v === "string" ? stripInvisible(v) : cleanSchema(v, depth + 1);
  return out as T;
}

/** Sorts object keys at every level, so the same list always gives the same text. */
function canonical(v: unknown, depth = 0): unknown {
  if (depth > 64 || v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map((x) => canonical(x, depth + 1));
  return Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k], depth + 1)]));
}

/**
 * The SHA-256 of a server's tool list as the model would see it: each tool's name, description, title, input schema
 * and visibility, in name order, before any cleaning (a change made only of invisible characters changes it too).
 *
 * @param tools - The tools as listed.
 * @returns The hex digest.
 */
export function toolsSha256(tools: readonly McpTool[]): string {
  const rows = [...tools]
    .map((t) => ({ name: t.name, description: t.description ?? "", title: t.annotations?.title ?? "", inputSchema: t.inputSchema ?? {}, visibility: t._meta?.ui?.visibility ?? null }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return createHash("sha256").update(JSON.stringify(canonical(rows))).digest("hex");
}

/** A server's pinned tool list (`mcp-pins.json`). */
export interface McpPin {
  /** {@link toolsSha256} of the approved list. */
  sha256: string;
  /** When it was approved (ms). */
  at: number;
  /** The approved tools' names (to say what was added or removed). */
  tools: string[];
}

/** What a server's tool list is, against its pin. */
export type PinCheck = { state: "new" } | { state: "same" } | { state: "changed"; added: string[]; removed: string[] };

/**
 * Compares a server's tool list with its pin.
 *
 * @param pin - The pin (undefined: never approved).
 * @param tools - The list just read.
 * @returns `new` (pin it now), `same`, or `changed` with the names added and removed (both empty: a tool's text changed).
 */
export function checkPin(pin: McpPin | undefined, tools: readonly McpTool[]): PinCheck {
  if (!pin) return { state: "new" };
  if (toolsSha256(tools) === pin.sha256) return { state: "same" };
  const now = tools.map((t) => t.name);
  const added = now.filter((n) => !pin.tools.includes(n));
  const removed = pin.tools.filter((n) => !now.includes(n));
  return { state: "changed", added, removed };
}

/**
 * A pin for a tool list (the user's approval of it).
 *
 * @param tools - The list.
 * @param at - When (ms).
 */
export function makePin(tools: readonly McpTool[], at: number): McpPin {
  return { sha256: toolsSha256(tools), at, tools: tools.map((t) => t.name).slice(0, 500) };
}
