/**
 * Routes of "Copy all for Gemini" (design-batch.ts): the list, the batch prompt for a selection (in copies), and the
 * mark that a copy was copied. Plain API calls, never chat messages (the page, the chat card and the phone use the same).
 */
import type { FastifyInstance } from "fastify";
import { parseDesignBatchRequest } from "@kesher/shared";
import type { DesignBatches } from "../design-batch.js";

/**
 * @param app - Fastify instance.
 * @param batches - The service.
 */
export async function designBatchRoutes(app: FastifyInstance, batches: DesignBatches): Promise<void> {
  app.get("/api/design-batch", async () => batches.list());
  app.post<{ Body: unknown }>("/api/design-batch", async (req, reply) => {
    const r = parseDesignBatchRequest(req.body);
    if (!r.ok) return reply.code(400).send({ error: r.error });
    try {
      return await batches.build(r.sel, { ...(r.maxChars ? { maxChars: r.maxChars } : {}), ...(r.maxItems ? { maxItems: r.maxItems } : {}) });
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  app.post<{ Body: { ids?: unknown } | null }>("/api/design-batch/asked", async (req, reply) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || ids.length > 200 || ids.some((i) => typeof i !== "string")) return reply.code(400).send({ error: "ids must be a list of design ids." });
    return { marked: await batches.markAsked(ids as string[]) };
  });
}
