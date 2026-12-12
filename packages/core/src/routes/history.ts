import type { FastifyInstance } from "fastify";
import { isHistoryKind, type HistoryStore } from "../history-db.js";

/**
 * The PC's local history (history-db.ts, task r-20261203-17): the read path for every kept chat, task and research
 * result. Read-only; the store is filled by `wireHistory`.
 *
 * - `GET /api/history?kind=chat|task|research&q=words&before=ISO&limit=N` — newest first, without the full text.
 * - `GET /api/history/:kind/:id` — one item with its text.
 *
 * @param app - Fastify instance.
 * @param store - The history store (undefined: the routes answer 503).
 */
export async function historyRoutes(app: FastifyInstance, store: HistoryStore | undefined): Promise<void> {
  app.get("/api/history", async (req, reply) => {
    if (!store) return reply.code(503).send({ error: "History is not available on this computer." });
    const q = req.query as Record<string, string | undefined>;
    if (q.kind !== undefined && !isHistoryKind(q.kind)) return reply.code(400).send({ error: "kind must be chat, task or research." });
    const limit = q.limit === undefined ? undefined : Number(q.limit);
    const items = await store.list({ kind: q.kind as never, q: q.q?.slice(0, 200), before: q.before, limit: Number.isFinite(limit) ? limit : undefined });
    return { backend: store.backend, items };
  });
  app.get("/api/history/:kind/:id", async (req, reply) => {
    if (!store) return reply.code(503).send({ error: "History is not available on this computer." });
    const { kind, id } = req.params as { kind: string; id: string };
    if (!isHistoryKind(kind)) return reply.code(400).send({ error: "kind must be chat, task or research." });
    const item = await store.get(kind, id);
    return item ?? reply.code(404).send({ error: "Not in the history." });
  });
}
