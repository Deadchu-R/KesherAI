import type { FastifyInstance } from "fastify";
import type { RoomHolder } from "../scene-holder.js";
import { roomKey } from "../scene-rooms.js";
import { pairedDeviceIdOf, pairedDeviceOf } from "../request-origin.js";

/**
 * Who else has the same scene open (scene-rooms.ts): the 3D editor beats about once a second with its camera and
 * selection and hears the others back. Everyone with their own key to this KesherAI (this computer, the phone, the
 * other paired devices) can join here; guests of a shared project join the same rooms through /api/guest/rooms/*
 * (routes/guests.ts), with their limits. The person's name is their device's, set by the server, and the room's key is
 * hashed, so the page cannot name anyone or reach another place.
 *
 * @param app - Fastify instance.
 * @param rooms - Who holds the rooms, shared with the guests' routes.
 */
export async function roomRoutes(app: FastifyInstance, rooms: RoomHolder): Promise<void> {
  const memberOf = (req: Parameters<typeof pairedDeviceOf>[0], tab: unknown) => `${pairedDeviceIdOf(req) ?? "this-computer"}:${String(tab ?? "").replace(/[^\w-]/g, "").slice(0, 40)}`;

  // A beat also answers the drag locks (the chips) and, with `since`, the writes accepted after that revision.
  app.post<{ Body: { room?: string; tab?: string; camera?: unknown; selection?: unknown; since?: unknown } }>("/api/rooms/beat", { bodyLimit: 32 * 1024 }, async (req, reply) => {
    if (!req.body?.room || !req.body?.tab) return reply.code(400).send({ error: "Say which scene and which tab." });
    const key = await roomKey(req.body.room);
    const since = typeof req.body.since === "number" ? (Number.isFinite(req.body.since) ? req.body.since : 0) : undefined;
    const r = await rooms.beat({ room: key, member: memberOf(req, req.body.tab), name: pairedDeviceOf(req) ?? "This computer", data: req.body, since });
    if ("error" in r) return reply.code(409).send(r);
    const { joined: _, ...answer } = r;
    return answer;
  });

  // Live co-editing (scene-edits.ts, COLLAB_PLAN.md GE-10): writes per property, last writer wins; `drag: true` holds a
  // soft lock on the written objects for a few seconds (renewed by each write of the drag); `release` ends the drag.
  app.post<{ Body: { room?: string; tab?: string; ops?: unknown; drag?: unknown; grab?: unknown; release?: unknown } }>("/api/rooms/edit", { bodyLimit: 32 * 1024 }, async (req, reply) => {
    if (!req.body?.room || !req.body?.tab) return reply.code(400).send({ error: "Say which scene and which tab." });
    const key = await roomKey(req.body.room);
    const release = req.body.release === true ? true : Array.isArray(req.body.release) ? req.body.release.filter((x): x is string => typeof x === "string").slice(0, 50) : undefined;
    const grab = typeof req.body.grab === "string" ? req.body.grab : undefined;
    const r = await rooms.edit(key, memberOf(req, req.body.tab), { grab, ops: req.body.ops, drag: req.body.drag === true, release });
    return reply.code(r.status).send(r.body);
  });

  app.post<{ Body: { room?: string; tab?: string } }>("/api/rooms/leave", async (req) => {
    await rooms.leave(await roomKey(req.body?.room), memberOf(req, req.body?.tab));
    return { ok: true };
  });
}
