import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";
import { findFfmpeg } from "../ffmpeg.js";
import { collectDiagnostics, parseToolVersion, type DiagnosticDetectors, type DiagnosticRow } from "../tool-diagnostics.js";
import { GATE_QUESTIONS, runSelfAudit, summarizeAudit } from "../self-audit.js";
import { findUnityEditors } from "../unity-hub.js";
import { forgetEngines, findEngines } from "../unreal-install.js";
import { runProgram } from "../unreal-tools.js";

/**
 * A tool's version from its version command (empty when it is not here; `[""]` when it runs but says no version).
 *
 * @param file - The program.
 * @param args - The version arguments.
 */
async function toolVersion(file: string, args: string[]): Promise<string[]> {
  const r = await runProgram(file, args, { timeoutMs: 15_000 });
  if (r.code !== 0) return [];
  return [parseToolVersion(r.out) ?? ""];
}

/**
 * The detectors on this computer, reusing the app's own lookups.
 *
 * @param s - Services (the engines folder and the Godot bridge).
 */
export function detectorsOf(s: Pick<KesherServices, "paths" | "godot">): DiagnosticDetectors {
  return {
    unreal: async () => (await findEngines()).map((e) => (e.kind === "source" ? `${e.version} (source)` : e.version)),
    unity: async () => findUnityEditors().map((e) => e.version),
    godot: async () => (await s.godot.findGodot()).map((g) => (g.csharp ? `${g.version} (.NET)` : g.version)),
    ffmpeg: async () => {
      const exe = await findFfmpeg(s.paths.engines);
      return exe ? toolVersion(exe, ["-version"]) : [];
    },
    git: () => toolVersion("git", ["--version"]),
  };
}

/**
 * Engine and tool diagnostics (tool-diagnostics.ts):
 * - GET /api/diagnostics/tools[?fresh=1] → `{ rows: DiagnosticRow[], at }`; `fresh=1` looks again for Unreal
 *   (its list is kept for a minute) and skips the short cache.
 *
 * @param app - The server.
 * @param s - Services.
 */
export async function diagnosticsRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const detectors = detectorsOf(s);
  /** The last answer, for 30 s: the page and the chat card may both ask at once. */
  let last: { at: number; rows: Promise<DiagnosticRow[]> } | undefined;
  app.get<{ Querystring: { fresh?: string } }>("/api/diagnostics/tools", async (req) => {
    const fresh = req.query.fresh === "1";
    if (fresh) forgetEngines();
    // collectDiagnostics never rejects: a failed lookup is a row with `error`.
    if (fresh || !last || Date.now() - last.at > 30_000) last = { at: Date.now(), rows: collectDiagnostics(detectors) };
    const now = last;
    return { rows: await now.rows, at: now.at };
  });
  // Read-only self-audit: GET probes through app.inject, each verified by a second run (self-audit.ts).
  app.get("/api/self-audit", async () => {
    const findings = await runSelfAudit(async (p) => {
      const r = await app.inject({ method: "GET", url: p.path, headers: p.headers });
      return { status: r.statusCode, headers: r.headers };
    });
    return { findings, summary: summarizeAudit(findings), questions: GATE_QUESTIONS, at: Date.now() };
  });
}
