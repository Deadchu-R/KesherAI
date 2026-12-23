import type { FastifyInstance } from "fastify";
import { isHistoryKind, type HistoryStore } from "../history-db.js";
import { askKesherdRoute, type KesherdPortOptions } from "../kesherd-port.js";

/**
 * The PC's local history (history-db.ts, task r-20261203-17): the read path for every kept chat, task and research
 * result. Read-only; the store is filled by `wireHistory`.
 *
 * - `GET /api/history?kind=chat|task|research&q=words&before=ISO&limit=N` — newest first, without the full text.
 * - `GET /api/history/changes?since=N&limit=N` — the change feed for the phone's own copy: items written (with
 *   their text) and removed after change number N, oldest first, in a bounded page (`next` cursor, `more`).
 * - `GET /api/history/:kind/:id` — one item with its text.
 *
 * @param app - Fastify instance.
 * @param store - The history store (undefined: the routes answer 503).
 * @param kesherd - With it, kesherd reads `history.db` when it is on and answers (kesherd-port.ts).
 */
export async function historyRoutes(app: FastifyInstance, store: HistoryStore | undefined, kesherd?: { dataDir: string; options: () => KesherdPortOptions }): Promise<void> {
  // Only history.db: with the `files` fallback a history.db there would be an old one.
  const fast = async (url: string) => (kesherd && store?.backend === "sqlite" ? askKesherdRoute(url, kesherd.dataDir, kesherd.options()) : undefined);
  const JSON_TYPE = "application/json; charset=utf-8";
  app.get("/api/history", async (req, reply) => {
    if (!store) return reply.code(503).send({ error: "History is not available on this computer." });
    const q = req.query as Record<string, string | undefined>;
    if (q.kind !== undefined && !isHistoryKind(q.kind)) return reply.code(400).send({ error: "kind must be chat, task or research." });
    const read = await fast(req.url);
    if (read !== undefined) return reply.type(JSON_TYPE).send(read);
    const limit = q.limit === undefined ? undefined : Number(q.limit);
    const items = await store.list({ kind: q.kind as never, q: q.q?.slice(0, 200), before: q.before, limit: Number.isFinite(limit) ? limit : undefined });
    return { backend: store.backend, items };
  });
  app.get("/api/history/changes", async (req, reply) => {
    if (!store) return reply.code(503).send({ error: "History is not available on this computer." });
    const q = req.query as Record<string, string | undefined>;
    const since = q.since === undefined ? 0 : Number(q.since);
    if (!Number.isFinite(since) || since < 0) return reply.code(400).send({ error: "since must be a change number (0 or more)." });
    const read = await fast(req.url);
    if (read !== undefined) return reply.type(JSON_TYPE).send(read);
    const limit = q.limit === undefined ? undefined : Number(q.limit);
    const page = await store.changes({ since, limit: Number.isFinite(limit) ? limit : undefined });
    return { backend: store.backend, ...page };
  });
  app.get("/api/history/:kind/:id", async (req, reply) => {
    if (!store) return reply.code(503).send({ error: "History is not available on this computer." });
    const { kind, id } = req.params as { kind: string; id: string };
    if (!isHistoryKind(kind)) return reply.code(400).send({ error: "kind must be chat, task or research." });
    const read = await fast(req.url);
    if (read !== undefined) return reply.type(JSON_TYPE).send(read);
    const item = await store.get(kind, id);
    return item ?? reply.code(404).send({ error: "Not in the history." });
  });
}
