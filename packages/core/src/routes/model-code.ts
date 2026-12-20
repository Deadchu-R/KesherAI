import type { FastifyInstance } from "fastify";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { KesherServices } from "../services.js";
import { isLocalRequest } from "../auth.js";
import { GEOMESHY, ensureGeoMeshy, exportRound, runModelLoop, type Check } from "../model-code.js";

/**
 * 3D modelling as code (model-code.ts). One call is one round of the agent's loop, so the live agent view, the phone
 * and the desktop all show the same steps:
 * - `POST /api/model-code/round` `{ code, checks?, name?, export? }` → `{ ok, error?, measurement, sheet (PNG, base64), files? }`.
 *   The agent reads the sheet and the measurements, critiques, and posts the next round with changed code.
 *   With `export: true` and passing checks the GLB / OBJ / STL are written under `model-code/<name>/` for the 3D editor.
 * - `GET /api/model-code/geomeshy` → whether the optional GeoMeshy side app is installed (pinned version).
 * - `POST /api/model-code/geomeshy/install` → installs it (first use only; refused while a game runs). Local only.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function modelCodeRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const toolDir = join(s.paths.root, "tools", "geomeshy");
  const outDir = join(s.paths.root, "model-code");

  app.post<{ Body: { code?: unknown; checks?: unknown; name?: unknown; export?: unknown } }>("/api/model-code/round", async (req, reply) => {
    const b = req.body ?? {};
    if (typeof b.code !== "string" || !b.code.trim() || b.code.length > 100_000) return reply.code(400).send({ error: "code is required (up to 100 KB)" });
    const checks = (Array.isArray(b.checks) ? b.checks : []).slice(0, 50) as Check[];
    const rounds = await runModelLoop({ propose: (() => { let used = false; return async () => (used ? undefined : ((used = true), b.code as string)); })(), checks, maxRounds: 1 });
    const r = rounds[0];
    if (!r || r.error) return { ok: false, error: r?.error ?? "no round ran" };
    let files: string[] | undefined;
    if (b.export === true && r.measurement?.ok) files = await exportRound(join(outDir, String(b.name ?? "model").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60) || "model"), String(b.name ?? "model"), r);
    return { ok: true, measurement: r.measurement, sheet: r.sheet?.toString("base64"), ...(files ? { files } : {}) };
  });

  app.get("/api/model-code/geomeshy", async () => ({
    version: GEOMESHY.version,
    installed: existsSync(join(toolDir, `geomeshy-${GEOMESHY.version}.ok`)),
    gameActive: s.gameSignal?.active() === true,
  }));

  app.post("/api/model-code/geomeshy/install", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "only on the computer" });
    const run = (cmd: string, args: string[]): Promise<void> =>
      new Promise((done, fail) => execFile(cmd, args, { timeout: 15 * 60_000, windowsHide: true }, (err) => (err ? fail(err) : done())));
    try {
      return { status: await ensureGeoMeshy({ dir: toolDir, gameActive: s.gameSignal?.active() === true, run }) };
    } catch (e) {
      return reply.code(500).send({ error: e instanceof Error ? e.message : String(e) });
    }
  });
}
