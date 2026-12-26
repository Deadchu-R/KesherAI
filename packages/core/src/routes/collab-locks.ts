import { join } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { KesherServices } from "../services.js";
import { LockStore } from "../collab-lock-store.js";
import type { GuestRole } from "../guests.js";
import type { Lock } from "../collab-locks.js";

/** What the guest routes know about the caller (from `guestBehind` in guests.ts). */
export type LockGuest = { id: string; name: string; projectId: string; role: GuestRole };

/** The label owners of locks carry; the owner (Roee's side) always shows as this, whatever the account. */
export const OWNER_LOCK_LABEL = "Owner";

/** The label of a guest on a lock: their name without the " (guest)" suffix. */
export const guestLockLabel = (name: string): string => name.replace(/ \(guest\)$/, "").slice(0, 60);

/**
 * Soft locks on scenes (docs/COLLAB_PLAN.md step 3, the API). Two doors onto one {@link LockStore}:
 * - the guest's: `/api/guest/locks` lists the project's locks, `/take` takes or renews one (needs "edit"), `/release` lets go;
 * - the owner's: `/api/projects/:id/locks` lists, takes over (an owner may always) and releases anyone's.
 * A lock is only a note the editors obey: it asks nothing of the engine and never writes a scene.
 *
 * @returns The store, so the guest-removal route can drop a removed guest's locks.
 */
export async function collabLockRoutes(
  app: FastifyInstance,
  s: KesherServices,
  guestBehind: (req: FastifyRequest) => LockGuest | undefined,
  refuse: (reply: FastifyReply) => unknown,
): Promise<LockStore> {
  const store = new LockStore(join(s.paths.root, "collab-locks.json"));
  await store.load();
  const bad = (reply: FastifyReply, error: string, code = 400) => reply.code(code).send({ error });
  type Body = { key?: unknown; ttlSeconds?: unknown };
  const ttl = (b: Body | undefined): number | undefined => (typeof b?.ttlSeconds === "number" ? b.ttlSeconds * 1000 : undefined);

  /** A lock as people see it: without who holds it inside. */
  const view = ({ holder: _h, ...lock }: Lock) => lock;

  /** Takes or renews for `owner`; the answer says who holds it when it is taken. */
  const take = async (reply: FastifyReply, projectId: string, owner: string, b: Body | undefined, override: boolean, holder = owner) => {
    const r = store.book(projectId).take(String(b?.key ?? ""), owner, ttl(b), override, holder);
    if (!r.ok) return r.reason === "taken" ? reply.code(409).send({ error: `Held by ${r.heldBy}.`, code: "taken", heldBy: r.heldBy, expiresAt: r.expiresAt }) : bad(reply, r.problem);
    await store.save();
    return { lock: view(r.lock), renewed: r.renewed };
  };
  const release = async (projectId: string, owner: string, b: Body | undefined, override: boolean) => {
    const released = store.book(projectId).release(String(b?.key ?? ""), owner, override);
    if (released) await store.save();
    return { released };
  };

  app.get("/api/guest/locks", async (req, reply) => {
    const g = guestBehind(req);
    if (!g) return refuse(reply);
    return { locks: store.list(g.projectId).map(view), you: guestLockLabel(g.name), canEdit: g.role === "edit" };
  });
  app.post<{ Body: Body }>("/api/guest/locks/take", { bodyLimit: 2048 }, async (req, reply) => {
    const g = guestBehind(req);
    if (!g) return refuse(reply);
    if (g.role !== "edit") return bad(reply, "This invite can only watch.", 403);
    return take(reply, g.projectId, guestLockLabel(g.name), req.body, false, g.id);
  });
  app.post<{ Body: Body }>("/api/guest/locks/release", { bodyLimit: 2048 }, async (req, reply) => {
    const g = guestBehind(req);
    if (!g) return refuse(reply);
    return release(g.projectId, g.id, req.body, false);
  });

  const known = (id: string) => Boolean(s.library.getProject(id));
  app.get<{ Params: { id: string } }>("/api/projects/:id/locks", async (req, reply) => (known(req.params.id) ? { locks: store.list(req.params.id).map(view) } : bad(reply, "No such project.", 404)));
  app.post<{ Params: { id: string }; Body: Body }>("/api/projects/:id/locks/take", { bodyLimit: 2048 }, async (req, reply) => (known(req.params.id) ? take(reply, req.params.id, OWNER_LOCK_LABEL, req.body, true) : bad(reply, "No such project.", 404)));
  app.post<{ Params: { id: string }; Body: Body }>("/api/projects/:id/locks/release", { bodyLimit: 2048 }, async (req, reply) => (known(req.params.id) ? release(req.params.id, OWNER_LOCK_LABEL, req.body, true) : bad(reply, "No such project.", 404)));
  return store;
}
