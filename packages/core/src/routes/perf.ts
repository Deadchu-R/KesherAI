import type { FastifyInstance } from "fastify";
import { comparePerf, readPerfFile, runPerf, savePerfRun } from "../perf-baseline.js";
import type { KesherServices } from "../services.js";
import { loadModel } from "./engine.js";

/**
 * "Performance: before vs after" (Settings, the phone and the connector read the same answer).
 *
 * - `GET /api/perf`: the saved baseline, the latest run and the comparison rows.
 * - `POST /api/perf/run`: measures now. Body `{ as?: "baseline" | "current", reload?: boolean }` (default `current`;
 *   `reload` also unloads and loads the local model again to time it, so it is off unless asked).
 *
 * @param app - The server.
 * @param s - The services.
 */
export async function perfRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const view = async () => {
    const f = await readPerfFile(s.paths.root);
    const current = f.runs[f.runs.length - 1];
    return { baseline: f.baseline ?? null, current: current ?? null, runs: f.runs.length, rows: comparePerf(f.baseline, current) };
  };
  app.get("/api/perf", async () => view());
  let running = false;
  app.post<{ Body: { as?: string; reload?: boolean } }>("/api/perf/run", async (req, reply) => {
    if (running) return reply.code(409).send({ error: "A measurement is already running." });
    running = true;
    try {
      const as = req.body?.as === "baseline" ? "baseline" : "current";
      const st = s.engine.status();
      const modelPath = st.running ? st.modelPath : undefined;
      const run = await runPerf({
        version: (await s.updater.version()).version,
        ...(st.running ? { model: { baseUrl: s.engine.baseUrl, apiKey: s.engine.apiKey } } : {}),
        ...(req.body?.reload === true && modelPath
          ? {
              reload: async () => {
                const t0 = performance.now();
                await s.engine.stop();
                const t1 = performance.now();
                await loadModel(s, modelPath);
                return { unloadMs: Math.round(t1 - t0), loadMs: Math.round(performance.now() - t1) };
              },
            }
          : {}),
      });
      await savePerfRun(s.paths.root, run, as);
      return view();
    } finally {
      running = false;
    }
  });
}
