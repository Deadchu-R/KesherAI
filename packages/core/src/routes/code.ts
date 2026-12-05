import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";
import { modelTurnFor } from "../conversations.js";
import { cleanInline, cleanWhy, inlinePrompt, whyPrompt } from "../code-complete.js";

/**
 * Copilot-style suggestions for KesherAI's code editor. The model is the one
 * chosen in Settings → Active models → "Code suggestions (inline)" (any chat
 * model: local, another computer's, or a cloud one), or the one the editor
 * names. Off when none is chosen.
 */
export function codeRoutes(app: FastifyInstance, s: KesherServices): void {
  app.post<{ Body: { prefix?: string; suffix?: string; language?: string; path?: string; model?: string; why?: boolean; lang?: string; suggestion?: string } }>("/api/code/complete", async (req, reply) => {
    const model = (typeof req.body?.model === "string" && req.body.model) || s.config.activeModels.codeInline;
    if (!model) return { text: "", off: true };
    const prefix = String(req.body?.prefix ?? "").slice(-6000);
    const suffix = String(req.body?.suffix ?? "").slice(0, 2000);
    if (!prefix.trim()) return { text: "" };
    const language = String(req.body?.language ?? "code").slice(0, 40);
    const path = String(req.body?.path ?? "").slice(0, 300);
    // The next-edit sheet's "Why?": the same call, but the model answers one sentence instead of the code to insert.
    const why = req.body?.why === true;
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 20_000);
    req.raw.on("close", () => stop.abort());
    let streamed = "";
    try {
      const content = why
        ? whyPrompt({ language, path, prefix, suffix, suggestion: String(req.body?.suggestion ?? "").slice(0, 4000), lang: String(req.body?.lang ?? "en").slice(0, 5) })
        : inlinePrompt({ language, path, prefix, suffix });
      const r = await modelTurnFor(s.registry, model)({ messages: [{ role: "user", content }], tools: [] }, stop.signal, (t) => {
        streamed += t;
        // Both answers are short: stop the model once it has written enough.
        if (why ? streamed.length > 500 : streamed.split("\n").length > 16 || streamed.length > 1500) stop.abort();
      }).catch((e: Error) => (stop.signal.aborted && streamed ? { text: streamed } : Promise.reject(e)));
      return why ? { why: cleanWhy(r.text || streamed), model } : { text: cleanInline(r.text || streamed, prefix, suffix), model };
    } catch (err) {
      if (stop.signal.aborted) return { text: "" };
      return reply.code(502).send({ error: (err as Error).message });
    } finally {
      clearTimeout(timer);
    }
  });
}
