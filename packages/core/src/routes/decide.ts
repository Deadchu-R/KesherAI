import type { FastifyInstance } from "fastify";
import { statfs } from "node:fs/promises";
import { DECISION_MODELS, decisionPreflight, inAutonomousWindow, parseDecide } from "@kesher/shared";
import type { KesherServices } from "../services.js";
import { DecideBlocked, DecisionService, decisionServiceOf } from "../decision-service.js";
import { quickLocalAllowed } from "../quick-ask.js";
import { nvidiaGpus } from "../server/build-engines.js";

/**
 * The app's decision service, made on first ask (making it loads and downloads nothing).
 *
 * @param s - Services.
 */
export function decisionFor(s: KesherServices): DecisionService {
  return decisionServiceOf(s, () =>
    new DecisionService({
      paths: s.paths,
      config: s.config,
      downloads: s.downloads,
      binary: () => s.engine.status().binaryPath,
      // The local-model rules of quick answers (quick-ask.ts): never during a game; a small file in the daytime when
      // Settings allow it; anything else only in the autonomous hours or Roee's one-off "large in the daytime".
      blocked: async (bytes) => {
        const game = (s.gameSignal?.blocksLocal() ?? false) || ((await s.gameSignal?.playing().catch(() => []))?.length ?? 0) > 0;
        if (game) return "game";
        const ok = quickLocalAllowed({ game, inWindow: inAutonomousWindow(new Date(), s.config.taskInbox.autonomousHours), bytes, daytime: s.config.quickAsk.daytime, largeNow: (s.config.quickAsk.largeUntil ?? 0) > Date.now() });
        return ok ? undefined : "hours";
      },
    }),
  );
}

/** The largest graphics card's memory and the models folder's free space, GB (undefined when unknown). */
async function hardware(dir: string): Promise<{ vramGb?: number; freeDiskGb?: number }> {
  const gpus = await nvidiaGpus().catch(() => []);
  const fs = await statfs(dir).catch(() => undefined);
  return {
    ...(gpus.length ? { vramGb: Math.max(...gpus.map((g) => g.vramTotal / 1024 ** 3)) } : {}),
    ...(fs ? { freeDiskGb: (fs.bavail * fs.bsize) / 1024 ** 3 } : {}),
  };
}

/**
 * The decision model's routes (desktop, phone and agents alike):
 *
 * - POST /v1/decide `{ prompt, options: string[], model? }` → `{ ok: true, model, probabilities: [{option, p}], best, ms }`;
 *   400 on a bad body, 409 `{ reason: "not-installed" | "game" | "hours" }` when it may not run now.
 * - GET  /api/models/decision → the catalog with installed / downloading / loaded and the VRAM and disk preflight.
 * - POST /api/models/decision/:id/install → starts the download (only on the user's tap), 409 when the preflight fails
 *   unless `{ force: true }`.
 *
 * @param app - Fastify.
 * @param s - Services.
 * @param make - The service (tests pass one with a fake model).
 */
export async function decideRoutes(app: FastifyInstance, s: KesherServices, make: () => DecisionService = () => decisionFor(s)): Promise<void> {
  app.post("/v1/decide", async (req, reply) => {
    const q = parseDecide(req.body);
    if ("error" in q) return reply.code(400).send({ ok: false, error: q.error });
    try {
      return { ok: true, ...(await make().decide(q)) };
    } catch (err) {
      if (err instanceof DecideBlocked) return reply.code(409).send({ ok: false, reason: err.reason, error: err.message });
      return reply.code(503).send({ ok: false, error: (err as Error).message });
    }
  });

  app.get("/api/models/decision", async () => {
    const d = make();
    const [installed, hw] = await Promise.all([d.installed(), hardware(s.paths.models)]);
    return {
      models: DECISION_MODELS.map((m) => ({ ...m, installed: installed.includes(m.id), downloading: d.busy(m.id), loaded: d.status().loaded === m.id, preflight: decisionPreflight(m, hw) })),
      ...(d.error() ? { error: d.error() } : {}),
      where: d.dir(),
    };
  });

  app.post<{ Params: { id: string }; Body: { force?: boolean } | undefined }>("/api/models/decision/:id/install", async (req, reply) => {
    const m = DECISION_MODELS.find((x) => x.id === req.params.id);
    if (!m) return reply.code(404).send({ ok: false, error: "No such decision model." });
    const pre = decisionPreflight(m, await hardware(s.paths.models));
    if (!pre.ok && req.body?.force !== true) return reply.code(409).send({ ok: false, problems: pre.problems });
    void make().install(m).catch(() => undefined);
    return { ok: true, started: true };
  });
}
