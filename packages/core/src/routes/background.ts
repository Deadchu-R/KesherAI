/**
 * A chat's background commands (background-commands.ts): the chip row at the top of the chat lists them, stops one
 * and shows the end of a finished one's output ("Show output").
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { BackgroundCommands } from "../background-commands.js";
import { askKesherdFor, type KesherdServices } from "../kesherd-port.js";

/** Output from this size on is read by kesherd when it is on, off the app's event loop. */
export const KESHERD_OUTPUT_MIN_BYTES = 1024 * 1024;

/**
 * Routes for background commands.
 *
 * @param app - Fastify instance.
 * @param background - The commands.
 * @param s - The services, to ask kesherd for a big output; without them the app reads it.
 */
export async function backgroundRoutes(app: FastifyInstance, background: BackgroundCommands, s?: KesherdServices): Promise<void> {
  // Without the working folder and the output file's path (the interface does not need them).
  app.get<{ Params: { id: string } }>("/api/conversations/:id/commands", async (req) => ({
    commands: background.list(req.params.id).map(({ id, command, state, exit, startedAt, endedAt }) => ({ id, command, state, exit, startedAt, endedAt })),
  }));
  app.post<{ Params: { id: string; cid: string } }>("/api/conversations/:id/commands/:cid/stop", async (req, reply) =>
    (await background.stop(req.params.id, req.params.cid)) ? { ok: true } : reply.code(404).send({ error: "This command is no longer running." }),
  );
  // "Run in background" on a running command card: the call's process moves to the registry (nothing runs again).
  app.post<{ Params: { id: string; callId: string } }>("/api/conversations/:id/tool-calls/:callId/background", async (req, reply) =>
    background.handoffForeground(req.params.id, req.params.callId) ? { ok: true } : reply.code(404).send({ error: "This command is no longer running." }),
  );
  app.get<{ Params: { id: string; cid: string }; Querystring: { tail?: string } }>("/api/conversations/:id/commands/:cid/output", async (req, reply) => {
    const c = background.list(req.params.id).find((x) => x.id === req.params.cid);
    if (!c) return reply.code(404).send({ error: "This command is gone." });
    // kesherd reads `background/<id>.log` of the data folder, so only for a log that is there.
    if (s && c.file === join(s.paths.root, "background", `${c.id}.log`) && ((await stat(c.file).catch(() => undefined))?.size ?? 0) >= KESHERD_OUTPUT_MIN_BYTES) {
      const query = req.url.indexOf("?");
      const fast = await askKesherdFor(`/api/conversations/${encodeURIComponent(c.convId)}/commands/${c.id}/output${query < 0 ? "" : req.url.slice(query)}`, s);
      if (fast !== undefined) return reply.type("application/json; charset=utf-8").send(fast);
    }
    return { output: await background.tail(c, Number(req.query.tail) || 30) };
  });
}
