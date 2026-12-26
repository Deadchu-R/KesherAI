import type { FastifyInstance } from "fastify";
import { askClosedChat, askRunSteps } from "../kesherd-closed-chat.js";
import type { KesherServices } from "../services.js";
import { listRuns, parseRunStates, runActivity, runStepsReader, transcriptOf, type RunSources } from "../runs.js";

/**
 * Agent runs (runs.ts): the Runs page's list, one run, its read-only transcript, and "Continue as a chat" (the run's
 * mark comes off, so it joins the chat list). The same from the phone (remote): the page asks the PC.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function runsRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const src: RunSources = {
    library: s.library,
    approvals: () => new Set(s.conversations.pendingApprovals().map((a) => a.conversationId)),
    tasks: async () => (s.taskInbox ? s.taskInbox.list() : []),
    steps: runStepsReader(s.library, (id) => s.conversations.liveEvents(id), (id) => askRunSteps(id, s)),
  };
  const one = async (id: string) => (await listRuns(src, { limit: 200 })).find((r) => r.id === id) ?? (await listRuns(src, { limit: 200, archived: true })).find((r) => r.id === id);

  /** The runs, newest first: `status` (comma-separated states), `taskId`, `limit` (1-200, default 50), `archived=1` (the archived runs instead). */
  app.get<{ Querystring: { status?: string; taskId?: string; limit?: string; archived?: string } }>("/api/runs", async (req) => {
    const limit = Number(req.query.limit);
    return listRuns(src, {
      states: parseRunStates(req.query.status),
      ...(req.query.taskId ? { taskId: req.query.taskId.slice(0, 80) } : {}),
      ...(req.query.archived === "1" ? { archived: true } : {}),
      ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}),
    });
  });

  /** One run, with its conversation id (404 when it is not a run, or no longer one after "Continue as a chat"). */
  app.get<{ Params: { id: string } }>("/api/runs/:id", async (req, reply) => {
    if (!s.library.summary(req.params.id)?.run) return reply.code(404).send({ error: "Run not found" });
    return (await one(req.params.id)) ?? reply.code(404).send({ error: "Run not found" });
  });

  /** A run's transcript, read-only (read from the saved conversation; no session is opened for it). */
  app.get<{ Params: { id: string } }>("/api/runs/:id/transcript", async (req, reply) => {
    if (!s.library.summary(req.params.id)?.run) return reply.code(404).send({ error: "Run not found" });
    // A working run is read from memory (its file is rewritten every few seconds, MBs to read and parse each poll).
    const mem = s.conversations.liveEvents(req.params.id);
    if (mem) {
      const pending = new Set(s.conversations.pendingApprovals().filter((a) => a.conversationId === req.params.id).map((a) => a.requestId));
      return { lines: transcriptOf(mem), activity: runActivity(mem, pending) };
    }
    // A multi-MB file: kesherd, when it runs, reads it instead of this process.
    const read = await askClosedChat(`/api/runs/${encodeURIComponent(req.params.id)}/transcript`, req.params.id, s);
    if (read !== undefined) return reply.type("application/json; charset=utf-8").send(read);
    const c = await s.library.getConversation(req.params.id);
    if (!c) return reply.code(404).send({ error: "Run not found" });
    return { lines: transcriptOf(c.events), activity: runActivity(c.events, new Set()) };
  });

  /** "Continue as a chat": the run's mark comes off and it joins the chat list; the page then opens the chat. */
  app.post<{ Params: { id: string } }>("/api/runs/:id/continue", async (req, reply) => {
    const c = await s.conversations.setRun(req.params.id, null);
    if (!c) return reply.code(404).send({ error: "Run not found" });
    return { conversationId: c.id };
  });
}
