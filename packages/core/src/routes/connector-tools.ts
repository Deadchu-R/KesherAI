/**
 * Settings > Connector and its chat card: which areas of KesherAI's tools other AI apps may use through MCP, and the
 * calls waiting for the owner's yes (tool-exposure.ts). Read on this computer or from a paired device (the phone's
 * Settings, remote); changes and answers only from the owner's own device (this computer or a paired one), never from
 * an MCP client, which has no device key.
 */
import type { FastifyInstance } from "fastify";
import { EXPOSURE_AREAS, GAME_DEV_PRESET, cleanAreaSwitches, areaIsOn, exposureAreaOf } from "@kesher/shared";
import { isLocalRequest, pairedDeviceOf } from "../request-origin.js";
import type { KesherServices } from "../services.js";

/**
 * Registers the connector-tools routes.
 *
 * @param app - The server.
 * @param s - The services.
 */
export async function connectorToolsRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const owner = (req: Parameters<typeof isLocalRequest>[0] & Parameters<typeof pairedDeviceOf>[0]) => isLocalRequest(req) || !!pairedDeviceOf(req);
  const denied = { error: "Only on this computer or a paired device." };

  app.get("/api/connector-tools", async (req, reply) => {
    if (!owner(req)) return reply.code(403).send(denied);
    if (!s.toolExposure) return reply.code(503).send({ error: "Not ready." });
    return s.toolExposure.status();
  });

  // One area on or off, or a preset: `game-dev` (design, 3D, sound, pictures, engines) or `defaults` (back to the starting state).
  app.put<{ Body: { area?: string; on?: boolean; preset?: string } }>("/api/connector-tools/areas", async (req, reply) => {
    if (!owner(req)) return reply.code(403).send(denied);
    const b = req.body ?? {};
    const now = { ...cleanAreaSwitches(s.config.mcpServer.areas) };
    if (b.preset === "game-dev") for (const a of EXPOSURE_AREAS) now[a.id] = GAME_DEV_PRESET.includes(a.id);
    else if (b.preset === "defaults") for (const a of EXPOSURE_AREAS) delete now[a.id];
    else if (typeof b.area === "string" && typeof b.on === "boolean" && EXPOSURE_AREAS.some((a) => a.id === b.area)) now[b.area] = b.on;
    else return reply.code(400).send({ error: "Send { area, on } or { preset: 'game-dev' | 'defaults' }." });
    s.config.mcpServer.areas = now;
    if (b.preset === "defaults") s.config.mcpServer.offTools = [];
    await s.saveConfig();
    return s.toolExposure?.status() ?? { areas: EXPOSURE_AREAS.map((a) => ({ id: a.id, on: areaIsOn(a.id, now) })) };
  });

  // One tool on or off inside its area.
  app.put<{ Body: { tool?: string; on?: boolean } }>("/api/connector-tools/tools", async (req, reply) => {
    if (!owner(req)) return reply.code(403).send(denied);
    const { tool, on } = req.body ?? {};
    if (typeof tool !== "string" || !exposureAreaOf(tool) || typeof on !== "boolean") return reply.code(400).send({ error: "Send { tool, on } with the name of a tool that can be exposed." });
    const off = new Set(s.config.mcpServer.offTools);
    if (on) off.delete(tool);
    else off.add(tool);
    s.config.mcpServer.offTools = [...off];
    await s.saveConfig();
    return s.toolExposure?.status() ?? { ok: true };
  });

  // The owner's answer to a call waiting for approval.
  app.post<{ Params: { id: string }; Body: { decision?: string; minutes?: number } }>("/api/connector-tools/jobs/:id", async (req, reply) => {
    if (!owner(req)) return reply.code(403).send(denied);
    const d = req.body?.decision;
    if (d !== "allow" && d !== "deny") return reply.code(400).send({ error: "decision must be allow or deny." });
    const minutes = typeof req.body?.minutes === "number" && Number.isFinite(req.body.minutes) ? req.body.minutes : undefined;
    const job = s.toolExposure?.decide(req.params.id, d, minutes);
    if (!job) return reply.code(404).send({ error: "That call is no longer waiting." });
    return job;
  });
}
