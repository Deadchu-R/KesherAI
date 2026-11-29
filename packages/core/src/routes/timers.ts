/**
 * The model's waiting chat timers (chat-timers.ts): listed in the chat's header (and later the Routines page), and
 * cancelled by the user.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ChatTimers } from "../chat-timers.js";
import { isScheduled } from "../chat-schedule.js";

/**
 * Routes for chat timers.
 *
 * @param app - Fastify instance.
 * @param timers - The timers.
 * @param titleOf - A chat's title (for the Scheduled list), or undefined when it is gone.
 */
export async function timerRoutes(app: FastifyInstance, timers: ChatTimers, titleOf: (convId: string) => string | undefined = () => undefined): Promise<void> {
  // Scheduled tasks have their own list below; the timers list is the one-shot ones.
  app.get<{ Querystring: { conv?: string } }>("/api/timers", async (req) => ({ timers: timers.list(req.query.conv || undefined).filter((t) => !isScheduled(t)).map((t) => ({ ...t, convTitle: titleOf(t.convId) ?? "" })) }));
  // Scheduled tasks (chat-schedule.ts): one chat's, or all (Settings › Scheduled), on the computer and the phone.
  app.get<{ Querystring: { conv?: string } }>("/api/scheduled", async (req) => ({
    scheduled: timers.scheduled(req.query.conv || undefined).map((t) => ({ ...t, convTitle: titleOf(t.convId) ?? "" })),
  }));
  // Past runs (time, result excerpt, the chat), newest first.
  app.get<{ Querystring: { conv?: string } }>("/api/scheduled/runs", async (req) => ({
    runs: timers.runs(req.query.conv || undefined).map((r) => ({ ...r, convTitle: titleOf(r.convId) ?? "" })),
  }));
  // Change when one runs: a scheduled task `{when}` (or `{at}` for a one-time one), a one-shot timer `{at}`; 400 says what to fix.
  const reschedule = (gone: string) => async (req: FastifyRequest<{ Params: { id: string }; Body: { at?: unknown; when?: unknown } | null }>, reply: FastifyReply) => {
    const r = await timers.reschedule(req.params.id, { at: req.body?.at, when: req.body?.when });
    if (r === undefined) return reply.code(404).send({ error: gone });
    return typeof r === "string" ? reply.code(400).send({ error: r }) : { ok: true, due: r.due, when: r.when };
  };
  app.post<{ Params: { id: string }; Body: { at?: unknown; when?: unknown } | null }>("/api/scheduled/:id/reschedule", reschedule("This scheduled task is gone."));
  app.post<{ Params: { id: string }; Body: { at?: unknown; when?: unknown } | null }>("/api/timers/:id/reschedule", reschedule("This timer is no longer waiting."));
  app.post<{ Params: { id: string; action: string } }>("/api/scheduled/:id/:action", async (req, reply) => {
    const { id, action } = req.params;
    if (action === "run") return (await timers.runNow(id)) ? { ok: true } : reply.code(404).send({ error: "This scheduled task is gone." });
    if (action !== "pause" && action !== "resume") return reply.code(400).send({ error: "Unknown action." });
    return (await timers.setPaused(id, action === "pause")) ? { ok: true } : reply.code(404).send({ error: "This scheduled task is gone." });
  });
  app.delete<{ Params: { id: string } }>("/api/scheduled/:id", async (req, reply) => ((await timers.cancel(req.params.id)) ? { ok: true } : reply.code(404).send({ error: "This scheduled task is gone." })));
  app.delete<{ Params: { id: string } }>("/api/timers/:id", async (req, reply) => ((await timers.cancel(req.params.id)) ? { ok: true } : reply.code(404).send({ error: "This timer is no longer waiting." })));
}
