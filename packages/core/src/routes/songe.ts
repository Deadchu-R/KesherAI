import { execFile } from "node:child_process";
import type { FastifyInstance } from "fastify";
import { isLocalRequest } from "../auth.js";
import type { KesherServices } from "../services.js";
import { SONGE_VERSION, frontierAllowed, readSongeSettings, songePlan } from "../songe.js";

/**
 * The Songe night trial (songe.ts; WORK_LIST 12): its settings, what may run now and the rollback. Everything works
 * the same from the phone through the hub (remote), except turning frontier distillation on, which spends money and
 * is allowed only on the computer itself.
 *
 * @param app - Fastify instance.
 * @param s - Services (the config is saved after a settings change).
 */
export async function songeRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const view = async () => {
    const settings = readSongeSettings(s.config.songe);
    const gameRunning = !!s.gameSignal && (s.gameSignal.active() || (await s.gameSignal.playing()).length > 0);
    return {
      settings,
      plan: songePlan(settings, { gameRunning, busy: false }),
      frontierAllowed: frontierAllowed(settings),
      version: SONGE_VERSION || null,
    };
  };

  app.get("/api/songe", view);

  app.put<{ Body: Record<string, unknown> }>("/api/songe/settings", async (req, reply) => {
    const b = req.body ?? {};
    const cur = readSongeSettings(s.config.songe);
    const next = readSongeSettings({ ...cur, ...b });
    if (b.enabled !== undefined && typeof b.enabled !== "boolean") return reply.code(400).send({ error: "enabled must be true or false." });
    // Frontier distillation spends a budget: only from the computer itself, and never through Claude Code.
    if (frontierAllowed(next) && !frontierAllowed(cur) && !isLocalRequest(req)) {
      return reply.code(403).send({ error: "Turn frontier distillation on from the computer." });
    }
    s.config.songe = { ...next };
    await s.saveConfig();
    return view();
  });

  // One-tap rollback to the previous LoRA (Songe's own command). Fails clearly when Songe is not installed.
  app.post("/api/songe/rollback", async (_req, reply) => {
    try {
      const out = await new Promise<string>((resolve, reject) =>
        execFile("songe", ["rollback"], { timeout: 60_000, windowsHide: true }, (e, stdout, stderr) =>
          e ? reject(new Error(String(stderr || e.message).slice(0, 400))) : resolve(String(stdout).slice(0, 2000)),
        ),
      );
      return { ok: true, output: out };
    } catch (e) {
      return reply.code(502).send({ error: `Songe rollback failed: ${(e as Error).message}` });
    }
  });
}
