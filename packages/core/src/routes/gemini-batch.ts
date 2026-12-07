/**
 * Routes of "Copy all for Gemini" (gemini-batch.ts): the list, the batch prompt for a selection (in copies), and the
 * mark that a copy was copied. Plain API calls, never chat messages (the page, the chat card and the phone use the same).
 */
import type { FastifyInstance } from "fastify";
import { BATCH_KEY, parseBatchRequest } from "@kesher/shared";
import type { GeminiBatches } from "../gemini-batch.js";

/**
 * @param app - Fastify instance.
 * @param batches - The service.
 */
export async function geminiBatchRoutes(app: FastifyInstance, batches: GeminiBatches): Promise<void> {
  app.get("/api/gemini-batch", async () => batches.list());
  app.post<{ Body: unknown }>("/api/gemini-batch", async (req, reply) => {
    const r = parseBatchRequest(req.body);
    if (!r.ok) return reply.code(400).send({ error: r.error });
    try {
      return await batches.build(r.sel, { ...(r.maxChars ? { maxChars: r.maxChars } : {}), ...(r.maxItems ? { maxItems: r.maxItems } : {}) });
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  // The one state model: "sent" (a copy reached the clipboard), "waiting" (returned) or "done" (hidden until the answer arrives).
  app.post<{ Body: { ids?: unknown; action?: unknown } | null }>("/api/gemini-batch/state", async (req, reply) => {
    const ids = req.body?.ids;
    const action = req.body?.action;
    if (!Array.isArray(ids) || ids.length > 200 || ids.some((i) => typeof i !== "string" || !BATCH_KEY.test(i))) return reply.code(400).send({ error: "ids must be a list of item keys (<kind>:<id>)." });
    if (action !== "sent" && action !== "waiting" && action !== "done") return reply.code(400).send({ error: "action must be sent, waiting or done." });
    // The new list goes back with the answer, so every card (page, chat, phone) shows the change at once, without a reload.
    const changed = await batches.setState(ids as string[], action);
    return { changed, list: await batches.list() };
  });
  // The owner's limits (items in progress at Gemini at once, items per copy, characters per copy): raised in the card or in Settings.
  app.get("/api/gemini-batch/limits", async () => batches.limits());
  app.put<{ Body: unknown }>("/api/gemini-batch/limits", async (req) => batches.setLimits(req.body));
  // The Gem instructions (every kind's rules, pasted once into a Gemini Gem) and the owner's "set up" mark (7.12).
  app.get("/api/gemini-batch/gem", async (_req, reply) => {
    try {
      return await batches.gem();
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  app.put<{ Body: { setUp?: unknown } | null }>("/api/gemini-batch/gem", async (req, reply) => {
    if (typeof req.body?.setUp !== "boolean") return reply.code(400).send({ error: "setUp must be true or false." });
    try {
      return await batches.setGem(req.body.setUp);
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  // How copies reach Gemini (connector, link or pasted text), kept on the PC so every card and the phone share it (7.12).
  app.put<{ Body: { mode?: unknown } | null }>("/api/gemini-batch/mode", async (req, reply) => {
    const mode = await batches.setMode(req.body?.mode);
    if (!mode) return reply.code(400).send({ error: "mode must be connector, link or text." });
    return { mode };
  });
  // The owner's order of the automatic list (↑ / ↓), kept on the PC so every card and the phone share it.
  app.put<{ Body: { order?: unknown } | null }>("/api/gemini-batch/order", async (req, reply) => {
    const order = await batches.setOrder(req.body?.order);
    if (!order) return reply.code(400).send({ error: "order must be a list of item keys (<kind>:<id>), at most 2000." });
    return { order };
  });
}
