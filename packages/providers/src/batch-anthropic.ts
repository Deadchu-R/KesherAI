/**
 * Anthropic Message Batches (r-20261205-236): `POST /v1/messages/batches`, `GET /v1/messages/batches/{id}`, the JSONL
 * at `results_url`, and `POST …/{id}/cancel`. About half the normal price; results within 24 hours.
 *
 * UNVERIFIED: the shapes below are written from the public API as known (docs.anthropic.com was not reachable when this
 * was built, see docs/RESEARCH_LOG.md "2026-12-20: Boomerang mode + Batch API pipeline"); the parser reads defensively.
 */
import { batchCall, batchCustomId, globalBatchFetch, type BatchAdapterOptions, type BatchItemResult, type BatchPoll, type BatchProvider, type BatchRequest } from "./batch.js";

/** The Anthropic API version header the adapter sends. */
export const ANTHROPIC_BATCH_VERSION = "2023-06-01";

/**
 * The Message Batches adapter.
 *
 * @param o - The key reader, the fetch and the base URL (default `https://api.anthropic.com/v1`).
 * @returns A {@link BatchProvider} named "anthropic".
 */
export function anthropicBatch(o: BatchAdapterOptions): BatchProvider {
  const f = o.fetch ?? globalBatchFetch;
  const base = (o.baseUrl ?? "https://api.anthropic.com/v1").replace(/\/+$/, "");
  const headers = (): Record<string, string> => {
    const key = o.key();
    if (!key) throw new Error("Anthropic batch: no API key in the Anthropic connection.");
    return { "x-api-key": key, "anthropic-version": ANTHROPIC_BATCH_VERSION, "content-type": "application/json" };
  };
  return {
    provider: "anthropic",
    async submit(items: readonly BatchRequest[], signal?: AbortSignal) {
      if (!items.length) throw new Error("Anthropic batch: nothing to send.");
      const requests = items.map((it) => ({
        custom_id: batchCustomId(it.id),
        params: { model: it.model, max_tokens: it.maxTokens ?? 8000, ...(it.system ? { system: it.system } : {}), messages: [{ role: "user", content: it.prompt }] },
      }));
      const j = (await batchCall(f, "Anthropic batch submit", `${base}/messages/batches`, { method: "POST", headers: headers(), body: JSON.stringify({ requests }), ...(signal ? { signal } : {}) })) as { id?: unknown };
      if (typeof j.id !== "string" || !j.id) throw new Error("Anthropic batch submit: no batch id in the answer.");
      return j.id;
    },
    async poll(batchId: string, signal?: AbortSignal): Promise<BatchPoll> {
      const h = headers();
      const j = (await batchCall(f, "Anthropic batch poll", `${base}/messages/batches/${encodeURIComponent(batchId)}`, { method: "GET", headers: h, ...(signal ? { signal } : {}) })) as { processing_status?: unknown; results_url?: unknown };
      if (j.processing_status !== "ended") return { state: "running" };
      // The results URL is the API's own; fall back to the documented path when it is missing.
      const url = typeof j.results_url === "string" && /^https:\/\//.test(j.results_url) ? j.results_url : `${base}/messages/batches/${encodeURIComponent(batchId)}/results`;
      const text = (await batchCall(f, "Anthropic batch results", url, { method: "GET", headers: h, ...(signal ? { signal } : {}) }, true)) as string;
      return { state: "ended", results: parseAnthropicResults(text) };
    },
    async cancel(batchId: string, signal?: AbortSignal) {
      await batchCall(f, "Anthropic batch cancel", `${base}/messages/batches/${encodeURIComponent(batchId)}/cancel`, { method: "POST", headers: headers(), ...(signal ? { signal } : {}) });
    },
  };
}

/**
 * The results JSONL: one line per item, `{custom_id, result: {type: succeeded|errored|canceled|expired, message?, error?}}`.
 *
 * @param text - The JSONL body.
 * @returns One result per readable line (unreadable lines are skipped).
 */
export function parseAnthropicResults(text: string): BatchItemResult[] {
  const out: BatchItemResult[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let j: { custom_id?: unknown; result?: { type?: unknown; message?: { content?: Array<{ type?: unknown; text?: unknown }>; usage?: { input_tokens?: unknown; output_tokens?: unknown } }; error?: { error?: { message?: unknown }; message?: unknown } } };
    try {
      j = JSON.parse(line) as typeof j;
    } catch {
      continue;
    }
    if (typeof j.custom_id !== "string") continue;
    const r = j.result ?? {};
    if (r.type === "succeeded") {
      const text = (r.message?.content ?? []).filter((c) => c.type === "text" && typeof c.text === "string").map((c) => c.text as string).join("\n").trim();
      const u = r.message?.usage ?? {};
      out.push({ id: j.custom_id, ok: true, text, ...(typeof u.input_tokens === "number" ? { inputTokens: u.input_tokens } : {}), ...(typeof u.output_tokens === "number" ? { outputTokens: u.output_tokens } : {}) });
    } else {
      const m = r.error?.error?.message ?? r.error?.message;
      out.push({ id: j.custom_id, ok: false, error: typeof m === "string" ? m.slice(0, 300) : `Anthropic batch: ${typeof r.type === "string" ? r.type : "no result"}` });
    }
  }
  return out;
}
