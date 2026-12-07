import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";
import { modelTurnFor } from "../conversations.js";
import { cleanInline, concurrencyGate, inlinePrompt, pickCodeModel } from "../code-complete.js";
import { cleanWhy, nextEditPrompt, nextEditWhyPrompt, parseNextEdit } from "../next-edit.js";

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
  app.post<{ Body: { text?: string; line?: number; language?: string; path?: string; model?: string } }>("/api/code/next-edit", async (req, reply) => {
    const model = pickCodeModel(s.registry, req.body?.model, s.config.activeModels.codeInline);
    if (!model) return { edit: null, off: true };
    const text = String(req.body?.text ?? "").slice(0, 200_000);
    if (!text.trim()) return { edit: null };
    const line = Math.max(1, Math.floor(Number(req.body?.line) || 1));
    const leave = nextEditGate.enter();
    if (!leave) return reply.code(429).send({ error: "Too many suggestions at once; try again in a moment." });
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 25_000);
    req.raw.on("close", () => stop.abort());
    try {
      const r = await modelTurnFor(s.registry, model)({ messages: [{ role: "user", content: nextEditPrompt({ language: String(req.body?.language ?? "code").slice(0, 40), path: String(req.body?.path ?? "").slice(0, 300), text, cursorLine: line }) }], tools: [] }, stop.signal, () => undefined);
      return { edit: parseNextEdit(r.text, text), model };
    } catch (err) {
      if (stop.signal.aborted) return { edit: null };
      return reply.code(502).send({ error: (err as Error).message });
      } finally {
      clearTimeout(timer);
      leave();
      }
      });

      /**
      * The sheet's "Why": the model says in one short sentence, in the person's language, why this suggested edit helps.
      * The same model, the same gate and timeout as the suggestion itself; `{ why: "" }` when the model gave nothing usable.
      */
    app.post<{ Body: { model?: string; text?: string; line?: number; language?: string; path?: string; lang?: string; edit?: { startLine?: number; endLine?: number; text?: string } } }>("/api/code/next-edit-why", async (req, reply) => {
    const model = pickCodeModel(s.registry, req.body?.model, s.config.activeModels.codeInline);
    if (!model) return reply.code(409).send({ off: true });
    const text = String(req.body?.text ?? "").slice(0, 80_000);
    const e = req.body?.edit;
    const startLine = Number(e?.startLine);
    const endLine = Number(e?.endLine);
    const newText = String(e?.text ?? "").slice(0, 3_000);
    if (!text || !newText || !Number.isInteger(startLine) || !Number.isInteger(endLine)) return { why: "" };
    const line = Math.max(1, Math.min(1_000_000, Number(req.body?.line ?? startLine) || startLine));
    const leave = nextEditGate.enter();
    if (!leave) return reply.code(429).send({ error: "Too many suggestions at once; try again in a moment." });
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 20_000);
    req.raw.on("close", () => stop.abort());
    try {
      const r = await modelTurnFor(s.registry, model)({
        messages: [{
          role: "user",
          content: nextEditWhyPrompt({ language: String(req.body?.language ?? "code").slice(0, 40), path: String(req.body?.path ?? "").slice(0, 300), text, cursorLine: line, edit: { startLine, endLine, text: newText }, lang: String(req.body?.lang ?? "en").slice(0, 5) }),
        }],
        tools: [],
      }, stop.signal, () => undefined);
      return { why: cleanWhy(r.text) };
    } catch (err) {
      if (stop.signal.aborted) return { why: "" };
      return reply.code(502).send({ error: (err as Error).message });
    } finally {
      clearTimeout(timer);
      leave();
    }
    });
    }
