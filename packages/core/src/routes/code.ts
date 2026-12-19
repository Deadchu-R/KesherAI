import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";
import { modelTurnFor } from "../conversations.js";
import { cleanInline, concurrencyGate, inlinePrompt, pickCodeModel } from "../code-complete.js";
import { answerComplete, cleanDiagnostics, EditHistory, nextEditPrompt, parseNextEdit } from "../next-edit.js";

/**
 * Copilot-style suggestions for KesherAI's code editor. The model is the one
 * chosen in Settings → Active models → "Code suggestions (inline)" (any chat
 * model: local, another computer's, or a cloud one), or the one the editor
 * names. Off when none is chosen.
 */
export function codeRoutes(app: FastifyInstance, s: KesherServices): void {
  // A newer keystroke aborts the older call, so a few at once is plenty; more is a loop or abuse (429).
  const inlineGate = concurrencyGate(3);
  const nextEditGate = concurrencyGate(2);
  const editHistory = new EditHistory();
  app.post<{ Body: { prefix?: string; suffix?: string; language?: string; path?: string; model?: string } }>("/api/code/complete", async (req, reply) => {
    const model = pickCodeModel(s.registry, req.body?.model, s.config.activeModels.codeInline);
    if (!model) return { text: "", off: true };
    const prefix = String(req.body?.prefix ?? "").slice(-6000);
    const suffix = String(req.body?.suffix ?? "").slice(0, 2000);
    if (!prefix.trim()) return { text: "" };
    const leave = inlineGate.enter();
    if (!leave) return reply.code(429).send({ error: "Too many suggestions at once; try again in a moment." });
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 20_000);
    req.raw.on("close", () => stop.abort());
    let streamed = "";
    try {
      const r = await modelTurnFor(s.registry, model)({ messages: [{ role: "user", content: inlinePrompt({ language: String(req.body?.language ?? "code").slice(0, 40), path: String(req.body?.path ?? "").slice(0, 300), prefix, suffix }) }], tools: [] }, stop.signal, (t) => {
        streamed += t;
        // A suggestion is short: stop the model once it has written enough.
        if (streamed.split("\n").length > 16 || streamed.length > 1500) stop.abort();
      }).catch((e: Error) => (stop.signal.aborted && streamed ? { text: streamed } : Promise.reject(e)));
      return { text: cleanInline(r.text || streamed, prefix, suffix), model };
    } catch (err) {
      if (stop.signal.aborted) return { text: "" };
      return reply.code(502).send({ error: (err as Error).message });
    } finally {
      clearTimeout(timer);
      leave();
    }
  });

  /**
   * The next small edit the model suggests (shown as a card with Apply / Dismiss; on a phone a bottom sheet).
   * Same model as the inline suggestions. Answers `{ edit: null }` when there is none, `{ off: true }` without a model.
   */
  app.post<{ Body: { text?: string; line?: number; language?: string; path?: string; model?: string; diagnostics?: unknown } }>("/api/code/next-edit", async (req, reply) => {
    const model = pickCodeModel(s.registry, req.body?.model, s.config.activeModels.codeInline);
    if (!model) return { edit: null, off: true };
    const text = String(req.body?.text ?? "").slice(0, 200_000);
    if (!text.trim()) return { edit: null };
    const line = Math.max(1, Math.floor(Number(req.body?.line) || 1));
    const path = String(req.body?.path ?? "").slice(0, 300);
    // The change since the last ask of this file joins the ring buffer of recent edits the model reads.
    const history = editHistory.record(path, text);
    const leave = nextEditGate.enter();
    if (!leave) return reply.code(429).send({ error: "Too many suggestions at once; try again in a moment." });
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 25_000);
    // The editor dropping the request (a newer keystroke) stops the model at once.
    req.raw.on("close", () => stop.abort());
    const started = Date.now();
    let streamed = "";
    let done = false;
    try {
      const prompt = nextEditPrompt({ language: String(req.body?.language ?? "code").slice(0, 40), path, text, cursorLine: line, history, diagnostics: cleanDiagnostics(req.body?.diagnostics) });
      const r = await modelTurnFor(s.registry, model)({ messages: [{ role: "user", content: prompt }], tools: [] }, stop.signal, (t) => {
        streamed += t;
        // Stop rule: the answer is one JSON object, so nothing after it is needed.
        if (!done && answerComplete(streamed)) {
          done = true;
          stop.abort();
        }
      }).catch((e: Error) => (done ? { text: streamed } : Promise.reject(e)));
      const edit = parseNextEdit(r.text || streamed, text);
      app.log.info({ ms: Date.now() - started, model, edit: Boolean(edit), history: history.length }, "next-edit latency");
      return { edit, model };
    } catch (err) {
      if (stop.signal.aborted) return { edit: null };
      return reply.code(502).send({ error: (err as Error).message });
    } finally {
      clearTimeout(timer);
      leave();
    }
  });
}
