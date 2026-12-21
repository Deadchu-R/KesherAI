import { homedir } from "node:os";
import { basename } from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { redactLeaks } from "@kesher/shared";
import { isLocalRequest, pairedDeviceOf } from "../auth.js";
import { modelTurnFor } from "../model-turn.js";
import { findGameProjects } from "../game-projects.js";
import { gameBlockedMessage } from "../game-signal.js";
import { findIdes, openInIde } from "../ide.js";
import { LOG_ALERT_EVERY_MS, logAlertNote } from "../log-alerts.js";
import { resolveLogFile } from "../log-open.js";
import { LOG_LEVELS, type LogLevel } from "../log-parse.js";
import { PATTERN_LABELS, type PatternLabel } from "../log-patterns.js";
import { cpuExplainReady, explainRunners, type ExplainRunner } from "../log-explain-runner.js";
import { explainPrompt, LogReader, summaryPrompt } from "../log-reader.js";
import { privacyContext } from "../privacy-guard.js";
import type { KesherServices } from "../services.js";
import { besideModelOf } from "../side-engine.js";

const levelsOf = (v?: string): LogLevel[] | undefined => {
  const l = (v ?? "").split(",").map((x) => x.trim()).filter((x): x is LogLevel => (LOG_LEVELS as readonly string[]).includes(x));
  return l.length ? l : undefined;
};
const numOf = (v?: string): number | undefined => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined);

/** Longest answer of the small CPU model for Explain (tokens): a few short paragraphs. */
const CPU_EXPLAIN_TOKENS = 500;
/** How long the CPU model may take (load + answer) before the next runner is tried (ms). */
const CPU_EXPLAIN_MS = 90_000;

/** Sends a reader error with its status (404 for an unknown source, 400 for a refused search or file). */
function fail(reply: FastifyReply, err: unknown, status = 400) {
  const e = err as Error & { statusCode?: number };
  return reply.code(e.statusCode ?? status).send({ error: e.message });
}

/**
 * The smart log reader (Roee, 2026-11-24; log-reader.ts): the Logs page's sources, search, patterns, labels and
 * "Explain" with the local model. Reading, labels and Explain work from a paired phone too; adding or removing a
 * file is allowed only on the computer itself (a path is typed there, and only files inside the home folder).
 *
 * - GET /api/logs/sources
 * - PUT /api/logs/sources/:id/mute { muted: boolean }
 * - GET /api/logs/search?source=&q=&regex=1&levels=error,warning&cats=&since=&until=&context=&limit=
 * - GET /api/logs/merged?sources=a,b,c&q=&regex=1&levels=error&since=&limit= (1 to 5 sources, merged by time)
 * - GET /api/logs/patterns?source=&levels=&since=&look=0 · GET /api/logs/patterns/:id/lines?source=&limit=
 * - PUT /api/logs/patterns/:id/label { source, label: "bug" | "known" | "ignore" | null, rebase?: true }
 *   (rebase with "ignore" = "Keep ignoring": the pattern's current rate becomes its baseline, so the surge pill goes)
 * - POST /api/logs/explain { kind: "pattern" | "hour", source?, patternId?, modelId?, lang? } (without a pick, the
 *   small watchdog model on the processor answers first; 409 `game` while a game runs, unless a cloud model was picked)
 * - POST /api/logs/open { file, line } (the computer itself only: opens a file named in a line in the code editor)
 * - POST /api/logs/files { path } · DELETE /api/logs/files/:id
 * - GET /api/logs/alert · PUT /api/logs/alert { on } (a phone note for a new error pattern in KesherAI's own log)
 *
 * @param app - Fastify instance.
 * @param s - The services (data folder, engines, registry, settings).
 */
export function logRoutes(app: FastifyInstance, s: KesherServices): void {
  const reader = new LogReader({
    root: s.paths.root,
    engineLog: () => s.engine.status().log,
    comfyLog: () => s.comfy.status().log,
    sdLogFile: () => s.sd.logFile,
    unrealProjects: async () => (await findGameProjects({ ...(s.unreal.projectFile ? { unrealFile: s.unreal.projectFile } : {}) })).filter((p) => p.kind === "unreal"),
  });

  app.get("/api/logs/sources", async () => ({ sources: await reader.list() }));

  app.put<{ Params: { id: string }; Body: { muted?: boolean } }>("/api/logs/sources/:id/mute", async (req, reply) => {
    if (!isLocalRequest(req) && !pairedDeviceOf(req)) return reply.code(403).send({ error: "Change this from the computer or a paired phone." });
    const muted = req.body?.muted;
    if (typeof muted !== "boolean") return reply.code(400).send({ error: "muted must be true or false." });
    try {
      await reader.setSourceMuted(req.params.id, muted);
      return { muted };
    } catch (err) {
      return fail(reply, err, 500);
    }
  });

  app.get<{ Querystring: Record<string, string | undefined> }>("/api/logs/search", async (req, reply) => {
    const q = req.query;
    if (!q.source) return reply.code(400).send({ error: "Choose a log." });
    try {
      return await reader.search(q.source, {
        ...(q.q ? { q: String(q.q) } : {}),
        regex: q.regex === "1" || q.regex === "true",
        ...(levelsOf(q.levels) ? { levels: levelsOf(q.levels)! } : {}),
        ...(q.cats ? { cats: String(q.cats).split(",").slice(0, 50) } : {}),
        ...(numOf(q.since) !== undefined ? { since: numOf(q.since)! } : {}),
        ...(numOf(q.until) !== undefined ? { until: numOf(q.until)! } : {}),
        ...(numOf(q.context) !== undefined ? { context: numOf(q.context)! } : {}),
        ...(numOf(q.limit) !== undefined ? { limit: numOf(q.limit)! } : {}),
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  /**
   * Several logs' lines merged into one list ordered by time (like lnav): the same query and filters as
   * /api/logs/search over 1 to 5 sources from /api/logs/sources, whose hits are merged k-way by the reader.
   * Reading needs no local request (like the other log routes); only adding or removing a file does.
   */
  app.get<{ Querystring: Record<string, string | undefined> }>("/api/logs/merged", async (req, reply) => {
    const q = req.query;
    const ids = [...new Set((q.sources ?? "").split(",").map((x) => x.trim()).filter(Boolean))];
    if (!ids.length) return reply.code(400).send({ error: "Choose the logs to merge." });
    if (ids.length > 5) return reply.code(400).send({ error: "Merge at most 5 logs at once." });
    const known = new Set((await reader.list()).map((x) => x.id));
    if (ids.some((id) => !known.has(id))) return reply.code(404).send({ error: "No such log source." });
    try {
      return await reader.mergedSearch(ids, {
        ...(q.q ? { q: String(q.q) } : {}),
        regex: q.regex === "1" || q.regex === "true",
        ...(levelsOf(q.levels) ? { levels: levelsOf(q.levels)! } : {}),
        ...(q.cats ? { cats: String(q.cats).split(",").slice(0, 50) } : {}),
        ...(numOf(q.since) !== undefined ? { since: numOf(q.since)! } : {}),
        ...(numOf(q.until) !== undefined ? { until: numOf(q.until)! } : {}),
        ...(numOf(q.limit) !== undefined ? { limit: numOf(q.limit)! } : {}),
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Querystring: Record<string, string | undefined> }>("/api/logs/patterns", async (req, reply) => {
    const q = req.query;
    if (!q.source) return reply.code(400).send({ error: "Choose a log." });
    try {
      const r = await reader.patterns(q.source, { ...(levelsOf(q.levels) ? { levels: levelsOf(q.levels)! } : {}), ...(numOf(q.since) !== undefined ? { since: numOf(q.since)! } : {}), look: q.look !== "0" });
      // The page needs a few line numbers per pattern at most (its lines come from /lines).
      return { ...r, patterns: r.patterns.slice(0, 500).map((p) => ({ ...p, lines: undefined })) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { source?: string; limit?: string } }>("/api/logs/patterns/:id/lines", async (req, reply) => {
    if (!req.query.source) return reply.code(400).send({ error: "Choose a log." });
    try {
      const r = await reader.patternLines(req.query.source, req.params.id, numOf(req.query.limit) ?? 50);
      if (!r) return reply.code(404).send({ error: "This pattern is no longer in the log (it may have rolled over)." });
      return { pattern: { ...r.pattern, lines: undefined }, entries: r.entries };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Params: { id: string }; Body: { source?: string; label?: PatternLabel | null; rebase?: boolean } }>("/api/logs/patterns/:id/label", async (req, reply) => {
    const { source, label, rebase } = req.body ?? {};
    if (!source) return reply.code(400).send({ error: "Choose a log." });
    if (label !== null && label !== undefined && !PATTERN_LABELS.includes(label)) return reply.code(400).send({ error: "The label is bug, known or ignore (or null to clear it)." });
    try {
      if (!(await reader.setLabel(source, req.params.id, label ?? null, { rebase: rebase === true }))) return reply.code(404).send({ error: "This pattern is no longer in the log." });
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /**
   * The runners for Explain, best first (log-explain-runner.ts): the user's pick alone, else the small watchdog model
   * on the processor, then the model beside the main one, the main engine's loaded model and a local chat model.
   * Never a cloud model unless picked.
   */
  const runners = (asked?: string): ExplainRunner[] => {
    const locate = (id: string) => {
      try {
        return s.registry.resolve(id).provider.location;
      } catch {
        return undefined;
      }
    };
    const st = s.engine.status();
    const cpu = s.cpuModels;
    const beside = besideModelOf(s.registry);
    const chat = s.config.activeModels.chat;
    return explainRunners({
      ...(asked ? { asked } : {}),
      locate,
      cpuReady: cpuExplainReady(cpu?.pool.status(), cpu?.enabled() ?? false, s.gameSignal?.blocksLocal() ?? false),
      ...(beside ? { beside } : {}),
      ...(st.running && st.modelPath && !st.job ? { main: `llamacpp/${basename(st.modelPath).replace(/\.gguf$/i, "")}` } : {}),
      ...(chat ? { chat } : {}),
    });
  };

  app.post<{ Body: { kind?: "pattern" | "hour"; source?: string; patternId?: string; modelId?: string; lang?: string } }>("/api/logs/explain", async (req, reply) => {
    const b = req.body ?? {};
    const he = b.lang === "he";
    let list = runners(b.modelId ? String(b.modelId) : undefined);
    // While a game runs nothing local answers (Roee, 07.12: no local model may slow a game); a picked cloud model still does.
    if (s.gameSignal?.blocksLocal()) {
      list = list.filter((r) => r.kind === "model" && r.cloud);
      if (!list.length) return reply.code(409).send({ error: gameBlockedMessage(s.gameSignal.apps())[he ? "he" : "en"], code: "game" });
    }
    if (!list.length) {
      return reply.code(400).send({ error: b.modelId ? "That model is not available." : "Load a local model first (Models), or pick a model for Explain.", code: "no-local-model" });
    }
    let prompt: { system: string; user: string };
    try {
      if (b.kind === "hour") {
        const list = await reader.recentErrors();
        if (!list.length) return { text: he ? "לא היו שגיאות בשעה האחרונה." : "No errors in the last hour.", model: null, hidden: 0 };
        prompt = summaryPrompt(list, he);
      } else {
        if (!b.source || !b.patternId) return reply.code(400).send({ error: "Choose a pattern to explain." });
        const r = await reader.patternLines(b.source, b.patternId, 5);
        if (!r) return reply.code(404).send({ error: "This pattern is no longer in the log." });
        const src = (await reader.list()).find((x) => x.id === b.source);
        prompt = explainPrompt(src?.name ?? b.source, r.pattern, r.entries, he);
      }
    } catch (err) {
      return fail(reply, err);
    }
    const clean = (t: string) => t.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim();
    let last: Error | undefined;
    for (const r of list) {
      if (r.kind === "cpu") {
        // The small watchdog model on the processor (the pool loads it on first use and unloads it after its idle
        // minutes). No model here, over the memory budget or too slow: the next runner answers.
        const cpu = s.cpuModels!;
        try {
          const text = clean(await cpu.complete("watchdog", [{ role: "system", content: prompt.system }, { role: "user", content: prompt.user }], { temperature: 0.2, maxTokens: CPU_EXPLAIN_TOKENS }, AbortSignal.timeout(CPU_EXPLAIN_MS)));
          if (text) {
            const file = cpu.pool.status().roles.find((x) => x.role === "watchdog")?.model?.replace(/\.gguf$/i, "");
            return { text, model: `${file ?? "watchdog"} (CPU)`, hidden: 0 };
          }
        } catch (err) {
          last = err as Error;
        }
        continue;
      }
      // Logs go to a cloud model only when the user picked it, and then with keys, emails, paths and the like hidden.
      let hidden = 0;
      let p = prompt;
      if (r.cloud) {
        const { ctx } = privacyContext();
        const red = redactLeaks(prompt.user, ctx);
        p = { ...prompt, user: red.text };
        hidden = red.hits.length;
      }
      try {
        const out = await modelTurnFor(s.registry, r.id)({ messages: [{ role: "system", content: p.system }, { role: "user", content: p.user }], tools: [] }, AbortSignal.timeout(180_000), () => undefined);
        return { text: clean(out.text), model: r.id, hidden };
      } catch (err) {
        last = err as Error;
      }
    }
    return reply.code(502).send({ error: last?.message ?? "No model could explain this." });
  });

  /**
   * Opens a source file named in a log line at its line in the first code editor found (log-open.ts checks the
   * path). On the computer itself only: the editor opens on its screen.
   */
  app.post<{ Body: { file?: string; line?: number } }>("/api/logs/open", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Open the file on the computer itself." });
    try {
      const roots = (await findGameProjects({ ...(s.unreal.projectFile ? { unrealFile: s.unreal.projectFile } : {}) })).map((p) => p.path);
      const file = await resolveLogFile(String(req.body?.file ?? ""), roots, homedir());
      const ide = (await findIdes())[0];
      if (!ide) return reply.code(404).send({ error: "No code editor was found on this computer." });
      const line = Math.floor(Number(req.body?.line));
      openInIde(ide, file, line >= 1 && line <= 1_000_000 ? line : 1);
      return { ok: true, editor: ide.name };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Body: { path?: string } }>("/api/logs/files", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Add a log file on the computer itself." });
    try {
      return { source: await reader.addFile(String(req.body?.path ?? "")) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>("/api/logs/files/:id", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Remove a log file on the computer itself." });
    if (!(await reader.removeFile(req.params.id))) return reply.code(404).send({ error: "No such added file." });
    return { ok: true };
  });

  // "Tell my phone about new errors" in KesherAI's own log (log-alerts.ts, opt-in). The PC or a paired phone may switch it.
  app.get("/api/logs/alert", async () => ({ on: await reader.alertOn() }));
  app.put<{ Body: { on?: boolean } }>("/api/logs/alert", async (req, reply) => {
    if (!isLocalRequest(req) && !pairedDeviceOf(req)) return reply.code(403).send({ error: "Change this from the computer or a paired phone." });
    if (typeof req.body?.on !== "boolean") return reply.code(400).send({ error: "on must be true or false." });
    await reader.setAlert(req.body.on);
    // Turning it on remembers the errors already there at once (the first check tells nothing).
    if (req.body.on) await reader.newErrorPatterns().catch(() => undefined);
    return { on: req.body.on };
  });
  const alertTimer = setInterval(() => void checkAlert(), LOG_ALERT_EVERY_MS);
  alertTimer.unref?.();
  app.addHook("onClose", async () => clearInterval(alertTimer));
  async function checkAlert(): Promise<void> {
    const fresh = await reader.newErrorPatterns().catch(() => []);
    if (!fresh.length) return;
    const n = logAlertNote(fresh, s.notifier.lang());
    await s.notifier.send({ ...n, phone: true, tags: ["warning"] }).catch(() => undefined);
  }
}
