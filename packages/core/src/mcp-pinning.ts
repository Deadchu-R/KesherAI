import { createHash } from "node:crypto";

/**
 * What a server was when it was first trusted: the SHA-256 of the program it runs and the SHA-256 of the shape of
 * its `tools/list` answer. The tool names, descriptions and input schemas are what the model reads before it acts,
 * so a program that swaps them mid-session is a tool-poisoning rug pull; this is what such a swap is measured
 * against.
 */
export interface McpServerManifest {
  /** SHA-256 of the server program (a stdio binary or script); `""` when there is no program (an online server). */
  binaryHash: string;
  /** SHA-256 of the tool names, descriptions and input schemas as the server lists them. */
  toolsSchemaHash: string;
  /** When the manifest was first taken, ISO time (kept for the screens and for debugging). */
  pinnedAt?: string;
}

/**
 * Hashes any value the way a manifest does: the object's own keys sorted, so the same tools written in a different
 * order hash the same. A program's bytes are hashed as bytes (never stringified).
 *
 * @param value - What to hash.
 * @returns The SHA-256, as hex.
 */
export function manifestHash(value: unknown): string {
  const h = createHash("sha256");
  if (value instanceof Uint8Array) h.update(value);
  else h.update(JSON.stringify(canonical(value)));
  return h.digest("hex");
}

/** The whole manifest: both hashes together (a short stand-in for "this exact server"). */
export function manifestFingerprint(m: McpServerManifest): string {
  return manifestHash([m.binaryHash, m.toolsSchemaHash]);
}

/**
 * Reads only what decides a tool's meaning: its name, its description and its input schema. The tools are sorted by
 * that content, so a server that lists the same tools in a different order is still the same server.
 *
 * @param tools - The server's `tools/list` answer.
 * @returns The SHA-256, as hex.
 */
export function toolsSchemaHash(tools: readonly { name?: string; description?: string; inputSchema?: unknown }[]): string {
  const entries = tools.map((t) => JSON.stringify(canonical([t.name ?? "", t.description ?? "", t.inputSchema ?? null])));
  entries.sort();
  return manifestHash(entries);
}

/** The status a server that drifted or was never pinned is left in. */
export type PinVerdict = "ok" | "unpinned" | "binary-changed" | "tools-changed";

/** What {@link validateManifest} found. */
export interface ManifestValidation {
  verdict: PinVerdict;
  /** What the server offers now: its program's hash (if it has one) and the hash of its tools as listed. */
  current: McpServerManifest;
  /** The server's own words about the drift, for the screen. */
  reason?: string;
}

/**
 * Decides whether a server is still the one that was pinned.
 *
 * The tool schema is compared in both directions: a tool, a description or a schema the server did not have before
 * is as much a rug pull as one that disappeared. Each side is checked only when it was measured: an online server
 * (or a program KesherAI cannot read) has no program hash, and a manifest taken before the tool list was read has
 * none either — both are judged on what was actually measured.
 *
 * @param pinned - The saved manifest, or `undefined` when the server was never pinned (the first connect pins it).
 * @param current - The manifest measured now.
 * @returns `ok`, `unpinned`, `binary-changed` or `tools-changed`, with the hashes found now.
 */
export function validateManifest(pinned: McpServerManifest | undefined, current: McpServerManifest): ManifestValidation {
  const out: ManifestValidation = { verdict: "unpinned", current };
  if (!pinned) return out;
  if (pinned.binaryHash && current.binaryHash && pinned.binaryHash !== current.binaryHash) {
    return { verdict: "binary-changed", current, reason: "The program this server runs is not the one that was approved." };
  }
  if (pinned.toolsSchemaHash && current.toolsSchemaHash && pinned.toolsSchemaHash !== current.toolsSchemaHash) {
    return { verdict: "tools-changed", current, reason: "This server now offers different tools than the ones that were approved." };
  }
  return { verdict: "ok", current };
}

/**
 * Sorts an object's keys at every depth, so two records that differ only in key order are the same value.
 *
 * @param value - Any JSON-like value.
 * @returns A copy with sorted keys.
 */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(src).sort()) out[k] = canonical(src[k]);
    return out;
  }
  return value;
}
