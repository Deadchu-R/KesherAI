import { existsSync, statSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { STARTUP_PARTS, startupMode, type StartupMode } from "@kesher/shared";
import type { KesherServices } from "../services.js";

/**
 * Settings › Computer and graphics card › What starts at start-up: every part with when it starts. The server reads
 * the choice once, at start (start-engines.ts, server.ts, server/routes.ts), so a change takes effect at the next start.
 * It works from the phone too (remote): it only chooses when a part starts.
 *
 * - `GET /api/startup` → `{ parts: [{ ...StartupPart, mode }] }` (the chat model's RAM includes its file when known).
 * - `PUT /api/startup` `{ id, mode }` → the same list; a locked part or a mode it does not offer is refused (400).
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export function startupRoutes(app: FastifyInstance, s: KesherServices): void {
  const list = () => ({
    parts: STARTUP_PARTS.map((p) => {
      let ramMb = p.ramMb;
      const last = s.config.engines.lastModel;
      if (p.id === "chat-model" && last && existsSync(last)) ramMb += Math.round(statSync(last).size / 1024 ** 2);
      // Not chosen yet: the older rule that start-engines.ts and server.ts still follow (kept loaded = at start-up).
      const c = s.config;
      const older = p.id === "chat-model" ? c.engines.autoLoadLast && c.guard.unloadAfterMinutes === 0 : p.id === "comfyui" ? c.comfyui.autoStart && c.guard.idleComfy === 0 : false;
      const mode: StartupMode = !c.startup?.[p.id] && older ? "boot" : startupMode(c.startup, p.id);
      return { ...p, ramMb, mode };
    }),
  });
  app.get("/api/startup", async () => list());
  app.put<{ Body: { id?: string; mode?: StartupMode } }>("/api/startup", async (req, reply) => {
    const { id, mode } = req.body ?? {};
    const part = STARTUP_PARTS.find((p) => p.id === id);
    if (!part || part.lockedEn) return reply.code(400).send({ error: "This part cannot be changed." });
    if (!mode || !part.modes.includes(mode)) return reply.code(400).send({ error: "This part does not offer that mode." });
    s.config.startup = { ...s.config.startup, [part.id]: mode };
    await s.saveConfig();
    return list();
  });
}
