import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";
import { isLocalRequest } from "../auth.js";
import { mergeLightSettings, programKey, resolveThresholds } from "../heavy-app.js";
import { gameBlockedMessage, releaseMinutes } from "../game-signal.js";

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
    const next = mergeLightSettings(s.config.lightProfile, req.body);
    s.config.lightProfile = { ...next, stopRuns: next.stopRuns !== false, releaseMinutes: releaseMinutes(next.releaseMinutes) };
    await s.saveConfig();
    await s.lightProfile?.tick().catch(() => undefined);
    return view();
  });

  // One tap "not a game" for the program that paused local work (19.12: ShellHost did, with no game open). Allowed from
  // the phone too: it only marks one program "ignore", the rule the PC's own list sets.
  app.post<{ Body: { app?: unknown } }>("/api/light-profile/not-a-game", async (req, reply) => {
    const name = typeof req.body?.app === "string" ? programKey(req.body.app).slice(0, 80) : "";
    if (!name) return reply.code(400).send({ error: "Which program?" });
    s.config.lightProfile = { ...s.config.lightProfile, programs: { ...s.config.lightProfile.programs, [name]: "ignore" } };
    await s.saveConfig();
    await s.lightProfile?.tick().catch(() => undefined);
    return view();
  });
}
