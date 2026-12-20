/**
 * Gemini Batch Mode (r-20261205-236): `POST /v1beta/models/{model}:batchGenerateContent` with the requests inline,
 * `GET /v1beta/{batches/…}` to poll, `POST /v1beta/{batches/…}:cancel`. About half the normal price; results within
 * 24 hours. Needs a key with billing (a free AI Studio key is refused by the provider; the error says so).
 *
 * UNVERIFIED: the request and response shapes are written from the public API as known (ai.google.dev was not
 * reachable when this was built, see docs/RESEARCH_LOG.md "2026-12-20: Boomerang mode + Batch API pipeline"). The
 * parser looks for the state and the inline responses in the places the API has used (`metadata`, `response`, top
 * level). When a response carries no `metadata.key`, its place in the list is returned as `#<index>` (the order the
 * requests were sent in) and the caller maps it back.
 */
import { batchCall, batchCustomId, globalBatchFetch, type BatchAdapterOptions, type BatchItemResult, type BatchPoll, type BatchProvider, type BatchRequest, type BatchRunState } from "./batch.js";

/**
 * The Gemini batch adapter.
 *
 * @param o - The key reader, the fetch and the base URL (default `https://generativelanguage.googleapis.com/v1beta`).
 * @returns A {@link BatchProvider} named "gemini".
 */
export function geminiBatch(o: BatchAdapterOptions): BatchProvider {
  const f = o.fetch ?? globalBatchFetch;
  const base = (o.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
  const headers = (): Record<string, string> => {
    const key = o.key();
    if (!key) throw new Error("Gemini batch: no API key in the Gemini connection.");
    return { "x-goog-api-key": key, "content-type": "application/json" };
  };
  const nameUrl = (name: string) => {
    const n = name.startsWith("batches/") ? name : `batches/${name}`;
    if (!/^batches\/[\w.-]+$/.test(n)) throw new Error("Gemini batch: not a batch name.");
    return `${base}/${n}`;
  };
  return {
    provider: "gemini",
    async submit(items: readonly BatchRequest[], signal?: AbortSignal) {
      if (!items.length) throw new Error("Gemini batch: nothing to send.");
      const model = items[0]!.model.replace(/^models\//, "");
      if (items.some((it) => it.model.replace(/^models\//, "") !== model)) throw new Error("Gemini batch: one model per batch.");
      const requests = items.map((it) => ({
        request: {
          contents: [{ role: "user", parts: [{ text: it.prompt }] }],
          ...(it.system ? { systemInstruction: { parts: [{ text: it.system }] } } : {}),
          generationConfig: { maxOutputTokens: it.maxTokens ?? 8000 },
        },
        metadata: { key: batchCustomId(it.id) },
      }));
      const body = { batch: { display_name: `kesher-${Date.now()}`, input_config: { requests: { requests } } } };
      const j = (await batchCall(f, "Gemini batch submit", `${base}/models/${encodeURIComponent(model)}:batchGenerateContent`, { method: "POST", headers: headers(), body: JSON.stringify(body), ...(signal ? { signal } : {}) })) as { name?: unknown };
      if (typeof j.name !== "string" || !j.name) throw new Error("Gemini batch submit: no batch name in the answer.");
      return j.name;
    },
    async poll(batchId: string, signal?: AbortSignal): Promise<BatchPoll> {
      const j = (await batchCall(f, "Gemini batch poll", nameUrl(batchId), { method: "GET", headers: headers(), ...(signal ? { signal } : {}) })) as Record<string, unknown>;
      return parseGeminiBatch(j);
    },
    async cancel(batchId: string, signal?: AbortSignal) {
      await batchCall(f, "Gemini batch cancel", `${nameUrl(batchId)}:cancel`, { method: "POST", headers: headers(), ...(signal ? { signal } : {}) });
    },
  };
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : undefined);

/**
 * A batch's state and results from a poll's answer (an operation, or the batch itself).
 *
 * @param j - The parsed answer.
 * @returns The state; the results once it succeeded.
 */
export function parseGeminiBatch(j: Obj): BatchPoll {
  const md = obj(j.metadata);
  const resp = obj(j.response);
  const raw = [md?.state, resp?.state, j.state].find((s) => typeof s === "string") as string | undefined;
  const state: BatchRunState = /SUCCEEDED/.test(raw ?? "") ? "ended"
    : /FAILED/.test(raw ?? "") ? "failed"
    : /CANCELL?ED/.test(raw ?? "") ? "cancelled"
    : /EXPIRED/.test(raw ?? "") ? "expired"
    : j.done === true && resp ? "ended"
    : "running";
  if (state !== "ended") {
    const err = obj(j.error);
    return { state, ...(state !== "running" ? { error: typeof err?.message === "string" ? err.message.slice(0, 300) : `Gemini batch ${state}.` } : {}) };
  }
  // Where the inline responses sit: response.inlinedResponses(.inlinedResponses), metadata.output…, dest….
  const holders = [resp, obj(md?.output), obj(resp?.output), obj(j.dest), obj(resp?.dest), obj(j.output)];
  let list: unknown[] | undefined;
  for (const h of holders) {
    const ir = h?.inlinedResponses;
    const arr = Array.isArray(ir) ? ir : Array.isArray(obj(ir)?.inlinedResponses) ? (obj(ir)!.inlinedResponses as unknown[]) : undefined;
    if (arr) {
      list = arr;
      break;
    }
  }
  if (!list) return { state: "failed", error: "Gemini batch ended without inline results (results in a file are not read yet)." };
  const results: BatchItemResult[] = list.map((v, i) => {
    const e = obj(v) ?? {};
    const key = obj(e.metadata)?.key;
    const id = typeof key === "string" ? key : `#${i}`;
    const err = obj(e.error);
    if (err) return { id, ok: false, error: typeof err.message === "string" ? err.message.slice(0, 300) : "Gemini batch: the item failed." };
    const r = obj(e.response) ?? {};
    const cand = Array.isArray(r.candidates) ? obj(r.candidates[0]) : undefined;
    const parts = obj(cand?.content)?.parts;
    const text = (Array.isArray(parts) ? parts : []).map((p) => obj(p)?.text).filter((t): t is string => typeof t === "string").join("").trim();
    const u = obj(r.usageMetadata) ?? {};
    if (!text) return { id, ok: false, error: `Gemini batch: no text in the answer${typeof cand?.finishReason === "string" ? ` (${cand.finishReason})` : ""}.` };
    return { id, ok: true, text, ...(typeof u.promptTokenCount === "number" ? { inputTokens: u.promptTokenCount } : {}), ...(typeof u.candidatesTokenCount === "number" ? { outputTokens: u.candidatesTokenCount } : {}) };
  });
  return { state: "ended", results };
}
