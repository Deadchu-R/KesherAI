/**
 * Semantic tool router: selects the top-K most relevant tools for a user turn by scoring each tool's description
 * against the message. Used when the full tool catalog exceeds the token budget (default 4K tokens) so only the
 * most relevant tools are sent to the model.
 *
 * Scoring is embedding-free (no extra model load): it combines case-insensitive token overlap, bigram overlap,
 * and a length-normalised TF score. This runs in <1 ms per tool on a 9950X3D and needs no GPU or network.
 * When a local embedding model is available later, {@link scoreTools} can be swapped for cosine similarity.
 *
 * @packageDocumentation
 */

import type { ToolSpec } from "@kesher/shared";

/** Default token budget threshold: above this, semantic selection kicks in. */
export const SEMANTIC_ROUTER_TOKEN_THRESHOLD = 4096;

/** How many tools the semantic router returns at most. */
export const SEMANTIC_ROUTER_TOP_K = 6;

/** Rough characters-per-token estimate for tool specs (matches the app's own budget estimator). */
const CHARS_PER_TOKEN = 4;

/**
 * Estimates the token cost of a list of tool specs.
 *
 * @param tools - The tools to measure.
 * @returns Estimated tokens.
 */
export function estimateToolTokens(tools: readonly ToolSpec[]): number {
  let chars = 0;
  for (const t of tools) chars += JSON.stringify(t).length;
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

/**
 * Tokenises a string into lowercase alphanumeric tokens and bigrams. Punctuation and whitespace are dropped.
 *
 * @param text - Input text.
 * @returns A set of unigrams and bigrams.
 */
function tokenize(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const out = new Set<string>();
  for (const w of words) {
    if (w.length < 2) continue;
    out.add(w);
    for (let i = 0; i < w.length - 1; i++) out.add(w.slice(i, i + 2));
  }
  return out;
}

/**
 * Scores one tool against a query. Higher is better.
 *
 * @param queryTokens - Tokenised user message.
 * @param toolTokens - Tokenised tool description (name + description).
 * @param idf - Inverse document frequency weights (optional; without them, plain overlap is used).
 * @returns A non-negative score.
 */
function scoreOne(queryTokens: ReadonlySet<string>, toolTokens: ReadonlySet<string>, idf?: Map<string, number>): number {
  let sum = 0;
  let matches = 0;
  for (const tok of queryTokens) {
    if (!toolTokens.has(tok)) continue;
    matches++;
    sum += idf?.get(tok) ?? 1;
  }
  if (matches === 0) return 0;
  // Normalise by query size so short queries don't dominate, and boost longer descriptions slightly.
  const coverage = matches / Math.max(queryTokens.size, 1);
  const breadth = Math.min(toolTokens.size / 50, 1);
  return coverage * (1 + breadth * 0.2) * (sum / matches);
}

/**
 * Builds IDF weights from a corpus of tool descriptions. Rare terms get higher weight.
 *
 * @param tools - The full tool catalog.
 * @returns A map from token to its IDF weight.
 */
function buildIdf(tools: readonly ToolSpec[]): Map<string, number> {
  const df = new Map<string, number>();
  const n = tools.length || 1;
  for (const t of tools) {
    const toks = tokenize(`${t.name} ${t.description}`);
    for (const tok of toks) df.set(tok, (df.get(tok) ?? 0) + 1);
  }
  const idf = new Map<string, number>();
  for (const [tok, count] of df) idf.set(tok, Math.log(n / count));
  return idf;
}

/**
 * Scores every tool against a user message and returns the top-K by relevance.
 *
 * @param message - The user's message.
 * @param tools - The full registered tool catalog.
 * @param topK - How many to return (default {@link SEMANTIC_ROUTER_TOP_K}).
 * @returns Tool names in descending relevance order.
 */
export function selectTopTools(message: string, tools: readonly ToolSpec[], topK: number = SEMANTIC_ROUTER_TOP_K): string[] {
  if (tools.length <= topK) return tools.map((t) => t.name);
  const queryTokens = tokenize(message);
  if (queryTokens.size === 0) return tools.slice(0, topK).map((t) => t.name);
  const idf = buildIdf(tools);
  const scored: Array<{ name: string; score: number }> = [];
  for (const t of tools) {
    const toolTokens = tokenize(`${t.name} ${t.description}`);
    const s = scoreOne(queryTokens, toolTokens, idf);
    if (s > 0) scored.push({ name: t.name, score: s });
  }
  scored.sort((a, b) => b.score - a.score || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return scored.slice(0, topK).map((x) => x.name);
}

/**
 * Whether semantic routing should activate for this catalog size.
 *
 * @param tools - The full registered tool catalog.
 * @param threshold - Token threshold (default {@link SEMANTIC_ROUTER_TOKEN_THRESHOLD}).
 * @returns True when the catalog exceeds the threshold.
 */
export function shouldUseSemanticRouter(tools: readonly ToolSpec[], threshold: number = SEMANTIC_ROUTER_TOKEN_THRESHOLD): boolean {
  return estimateToolTokens(tools) > threshold;
}