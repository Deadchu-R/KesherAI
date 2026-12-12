import type { FastifyInstance } from "fastify";
import { roomKey, type SceneRooms } from "../scene-rooms.js";
import { pairedDeviceIdOf, pairedDeviceOf } from "../request-origin.js";

/**
 * Who else has the same scene open (scene-rooms.ts): the 3D editor beats about once a second with its camera and
 * selection and hears the others back. Everyone with their own key to this KesherAI (this computer, the phone, the
 * other paired devices) can join here; guests of a shared project join the same rooms through /api/guest/rooms/*
 * (routes/guests.ts), with their limits. The person's name is their device's, set by the server, and the room's key is
 * hashed, so the page cannot name anyone or reach another place.
 *
 * @param app - Fastify instance.
 * @param rooms - The rooms, shared with the guests' routes.
 */
export async function roomRoutes(app: FastifyInstance, rooms: SceneRooms): Promise<void> {
  const memberOf = (req: Parameters<typeof pairedDeviceOf>[0], tab: unknown) => `${pairedDeviceIdOf(req) ?? "this-computer"}:${String(tab ?? "").replace(/[^\w-]/g, "").slice(0, 40)}`;

  // A beat also answers the drag locks (the chips) and, with `since`, the writes accepted after that revision.
  app.post<{ Body: { room?: string; tab?: string; camera?: unknown; selection?: unknown; since?: unknown } }>("/api/rooms/beat", { bodyLimit: 32 * 1024 }, async (req, reply) => {
    if (!req.body?.room || !req.body?.tab) return reply.code(400).send({ error: "Say which scene and which tab." });
    const key = await roomKey(req.body.room);
    const r = rooms.beat(key, memberOf(req, req.body.tab), pairedDeviceOf(req) ?? "This computer", req.body);
    if ("error" in r) return reply.code(409).send(r);
    const since = typeof req.body.since === "number" ? rooms.edits.since(key, req.body.since) : undefined;
    return { others: r.others, drags: rooms.edits.locks(key), ...(since ? { edits: since.edits, rev: since.rev } : {}) };
  });

  // Live co-editing (scene-edits.ts, COLLAB_PLAN.md GE-10): writes per property, last writer wins; `drag: true` holds a
  // soft lock on the written objects for a few seconds (renewed by each write of the drag); `release` ends the drag.
  app.post<{ Body: { room?: string; tab?: string; ops?: unknown; drag?: unknown; grab?: unknown; release?: unknown } }>("/api/rooms/edit", { bodyLimit: 32 * 1024 }, async (req, reply) => {
    if (!req.body?.room || !req.body?.tab) return reply.code(400).send({ error: "Say which scene and which tab." });
    const key = await roomKey(req.body.room);
    const member = memberOf(req, req.body.tab);
    const who = rooms.who(key, member);
    if (!who) return reply.code(409).send({ error: "Open the scene first (no beat from this tab).", code: "not-in-room" });
    if (who.guest) return reply.code(403).send({ error: "Guests look and follow only." });
    if (typeof req.body.grab === "string") {
      const g = rooms.edits.grab(key, member, who, req.body.grab);
      if (!g.ok) return reply.code("problem" in g ? 400 : 409).send("problem" in g ? { error: g.problem } : { error: `${g.heldBy} is moving it.`, code: "clash", ...g });
      return { lock: g.lock, drags: rooms.edits.locks(key) };
    }
    const res = req.body.ops !== undefined ? rooms.edits.apply(key, member, who, req.body.ops, req.body.drag === true) : undefined;
    if (req.body.release === true) rooms.edits.release(key, member);
    else if (Array.isArray(req.body.release)) rooms.edits.release(key, member, req.body.release.filter((x): x is string => typeof x === "string").slice(0, 50));
    return { ...(res ?? { accepted: [], clashes: [], rejected: 0, rev: rooms.edits.since(key, Infinity).rev }), drags: rooms.edits.locks(key) };
  });

  app.post<{ Body: { room?: string; tab?: string } }>("/api/rooms/leave", async (req) => {
    rooms.leave(await roomKey(req.body?.room), memberOf(req, req.body?.tab));
    return { ok: true };
  });
}
