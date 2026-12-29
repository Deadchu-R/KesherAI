import type { FastifyInstance } from "fastify";
import { tvDevices } from "@kesher/agent";
import { isLocalRequest } from "../auth.js";

/**
 * Pairing a TV (Kesher TV on Android TV / Google TV): a QR code with a 6-hex-digit PIN, and a manual IP fallback.
 * Changes only from the computer that runs KesherAI.
 *
 * @param app - Fastify instance.
 */
export async function tvRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/tv", async () => ({ devices: tvDevices.list(), pairing: tvDevices.current() ?? null }));

  app.post("/api/tv/pair/start", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Pair a TV from the computer that runs KesherAI." });
    return tvDevices.startPairing();
  });

  app.post<{ Body: { ip?: string; pin?: string } }>("/api/tv/pair/confirm", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Pair a TV from the computer that runs KesherAI." });
    try {
      const d = await tvDevices.pairWithIp(String(req.body?.ip ?? "").trim(), String(req.body?.pin ?? "").trim());
      return { id: d.id, name: d.name, ip: d.ip };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.delete<{ Params: { id: string } }>("/api/tv/:id", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Remove a TV from the computer that runs KesherAI." });
    return { ok: tvDevices.remove(req.params.id) };
  });
}
