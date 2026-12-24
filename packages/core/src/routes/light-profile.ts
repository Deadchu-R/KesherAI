import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";
import { isLocalRequest } from "../auth.js";
import { mergeLightSettings, resolveThresholds } from "../heavy-app.js";
import { gameBlockedMessage, releaseMinutes } from "../game-signal.js";
import { changeFromKesherd } from "../kesherd-settings.js";

/**
 * The automatic light profile (heavy-app.ts): its status (also for the phone) and its settings (this computer only,
 * like the guard's limits).
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function lightProfileRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  // `game`: the shared "a game is running" signal (game-signal.ts) and the message a refused local start shows.
  const view = () => {
    const game = s.gameSignal?.view();
    return { ...(s.lightProfile?.status() ?? { on: false, enabled: s.config.lightProfile.enabled, apps: [], why: [], unloaded: [], chatOnCpu: false }), settings: { ...s.config.lightProfile, thresholds: resolveThresholds(s.config.lightProfile.thresholds) }, ...(game?.active ? { game: { ...game, message: gameBlockedMessage(game.apps) } } : {}) };
  };

  app.get("/api/light-profile", async () => view());

  app.put<{ Body: unknown }>("/api/light-profile", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Change the light profile on the computer that runs KesherAI." });
    const fields = { enabled: true, unloadGpu: true, keepCpuPool: true, pauseInbox: true, reloadWhenDone: true, chatOnCpu: true, stopRuns: true, releaseMinutes: true } as const;
    if (!(await changeFromKesherd("/api/light-profile", req.body, { lightProfile: fields }, s))) {
      const next = mergeLightSettings(s.config.lightProfile, req.body);
      s.config.lightProfile = { ...next, stopRuns: next.stopRuns !== false, releaseMinutes: releaseMinutes(next.releaseMinutes) };
    }
    await s.saveConfig();
    await s.lightProfile?.tick().catch(() => undefined);
    return view();
  });
}
