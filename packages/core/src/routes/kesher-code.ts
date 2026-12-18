import type { FastifyInstance, FastifyReply } from "fastify";
import { codeWorktrees, SESSION_ID, type CodeSession } from "../code-worktrees.js";
import type { KesherServices } from "../services.js";

/**
 * kesher-code, the Coding Agent side app (its own window, `#/kesher-code/<conversation>`): one Git worktree per code
 * session (the conversation id), with undo points that only touch that session's worktree. Its terminal is the usual
 * conversation terminal with `?session=1`, which runs in the session's worktree.
 */
export async function kesherCodeRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const view = (x: CodeSession) => ({ id: x.id, dir: x.dir, snapshots: x.snapshots });
  const fail = (reply: FastifyReply, err: unknown) => reply.code(400).send({ error: (err as Error).message });
  const current = (id: string) => {
    const x = codeWorktrees.get(id);
    return x ? view(x) : {};
  };

  app.get("/api/kesher-code/sessions", async () => ({ sessions: codeWorktrees.list().map(view) }));

  /** Opens (or returns) the session's worktree, made from the conversation's folder. */
  app.post<{ Params: { id: string } }>("/api/kesher-code/sessions/:id", async (req, reply) => {
    const id = req.params.id;
    if (!SESSION_ID.test(id)) return reply.code(400).send({ error: "Bad session id." });
    const c = s.library.summary(id);
    const folder = c ? s.conversations.workspaceOf(c) : undefined;
    if (!folder) return reply.code(404).send({ error: "This conversation has no folder." });
    try {
      return view(await codeWorktrees.open(id, folder));
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Takes an undo point of the session's worktree. */
  app.post<{ Params: { id: string }; Body: { label?: unknown } }>("/api/kesher-code/sessions/:id/snapshot", async (req, reply) => {
    try {
      const label = typeof req.body?.label === "string" ? req.body.label : undefined;
      const snapshot = await codeWorktrees.snapshot(req.params.id, label);
      return { snapshot, ...current(req.params.id) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Goes back to an undo point (the last one if `to` is left out). */
  app.post<{ Params: { id: string }; Body: { to?: unknown } }>("/api/kesher-code/sessions/:id/undo", async (req, reply) => {
    try {
      const to = req.body?.to;
      const restored = await codeWorktrees.undo(req.params.id, typeof to === "number" && Number.isInteger(to) ? to : undefined);
      return { restored, ...current(req.params.id) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Closes the session: its worktree and undo points go. */
  app.delete<{ Params: { id: string } }>("/api/kesher-code/sessions/:id", async (req) => ({ closed: await codeWorktrees.close(req.params.id) }));
}
