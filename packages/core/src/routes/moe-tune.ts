/**
 * "Tune for this PC" for mixture-of-experts models (docs/WORK_LIST.md #58, M3 and M4). Models > gear calls these
 * routes, on the phone through the same server as on the computer:
 *
 * - `GET  /api/models/moe-tune`      the saved tunings (by file name) and the sweep that runs now.
 * - `POST /api/models/moe-tune`      reads the GGUF header, plans the split (`planMoeOffload`), saves it to
 *                                    `engines.modelSettings` and, with `sweep: true`, also measures it.
 * - `POST /api/models/moe-bench`     the benchmark alone (M3): llama-bench for a few `--n-cpu-moe` values.
 * - `POST /api/models/moe-bench/stop` stops it.
 * - `GET  /api/models/moe-catalog`    the big MoE models (licence, size, "needs offload") marked for this computer; nothing downloads (M6).
 * - `GET  /api/models/spec-support`  what this engine build's `--help` shows for speculative decoding and whether the file has an MTP head (M5; no model loads).
 * - `GET  /api/models/kv-profile`    the context memory (KV cache) at each context size for f16 / q8_0 / q4_0, from the header; no model loads.
 *
 * Nothing runs by itself: the benchmark starts only on a click, never while a game runs (it is refused with a plain
 * message, and a sweep ends early if a game starts), and the engine's own model is unloaded for it and loaded back.
 * The planning part loads no model at all. The program starter and the file reader are injectable for tests.
 */
import { availableParallelism } from "node:os";
import { open, stat } from "node:fs/promises";
import { basename } from "node:path";
import type { FastifyInstance } from "fastify";
import { checkLoadSettings, isMoeHeader, markMoeCatalog, parseSpecSupport, planMoeOffload, readGgufMoeHeader, type GgufMoeHeader, type ModelLoadSettings, type MoeMachine, type MoeOffloadPlan } from "@kesher/shared";
import { budgetOf, detectHardwareCached, kvProfile, type MemoryBudget } from "@kesher/downloads";
import type { KesherServices } from "../services.js";
import { gameBlockedMessage } from "../game-signal.js";
import { insideAny, looksLikeGguf } from "../model-scan.js";
import { machineFromHardware, runMoeSweep, sweepValues, type BenchSpawner, type MoeBenchRow } from "../moe-bench.js";
import { mtpLayers } from "../gguf.js";
import { engineBusy, loadModel } from "./engine.js";

/** How the header is read: the first bytes of the file and its size. */
export type HeaderReader = (path: string, bytes: number) => Promise<{ buf: Buffer; size: number }>;

/** What tests replace. */
export interface MoeTuneDeps {
  /** Runs llama-bench (default: the engine's). */
  spawn?: BenchSpawner;
  /** Reads the start of a file (default: the disk). */
  readHead?: HeaderReader;
  /** The machine's numbers (default: detected hardware). */
  machine?: () => Promise<MoeMachine>;
  /** The engine's `--help` text (default: the engine's; "" when not installed). */
  help?: () => Promise<string>;
  /** How many MTP layers a file has (default: reads the GGUF header). */
  mtp?: (path: string) => Promise<number>;
  /** Loads a model back after a sweep (default: the engine's loader). */
  reload?: (path: string) => Promise<unknown>;
  /** The graphics card's and system memory (default: detected hardware). */
  budget?: () => Promise<MemoryBudget>;
}

/** The sweep as the page sees it. */
export interface MoeRunView {
  model: string;
  status: "running" | "done" | "failed" | "stopped";
  step: number;
  steps: number;
  rows: MoeBenchRow[];
  /** Best row, when one wrote anything. */
  best?: MoeBenchRow;
  /** True when a game started and the sweep ended early. */
  gameStopped?: boolean;
  error?: string;
  startedAt: string;
}

/** Header sizes tried in turn: most models need the first, a big tokenizer list the later ones. */
const HEAD_BYTES = [4 << 20, 16 << 20, 64 << 20];

/** Default reader: the first `bytes` bytes and the file size. */
const readHeadFromDisk: HeaderReader = async (path, bytes) => {
  const size = (await stat(path)).size;
  const fh = await open(path, "r");
  try {
    const buf = Buffer.alloc(Math.min(bytes, size));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return { buf: buf.subarray(0, bytesRead), size };
  } finally {
    await fh.close();
  }
};

/**
 * Reads the MoE header of a file, reading more of it when the first part was too short.
 *
 * @param path - The GGUF file.
 * @param read - The reader.
 * @returns The header, or a short reason (in English; the page shows its own words per reason).
 */
export async function loadMoeHeader(path: string, read: HeaderReader): Promise<{ ok: true; header: GgufMoeHeader } | { ok: false; error: string }> {
  for (const n of HEAD_BYTES) {
    const { buf, size } = await read(path, n);
    const r = readGgufMoeHeader(buf, size);
    if (r.ok) return r;
    if (r.error !== "truncated" || buf.length >= size) return { ok: false, error: r.error };
  }
  return { ok: false, error: "truncated" };
}

/**
 * The routes above.
 *
 * @param app - Fastify instance.
 * @param s - The services.
 * @param deps - Test replacements.
 */
export async function moeTuneRoutes(app: FastifyInstance, s: KesherServices, deps: MoeTuneDeps = {}): Promise<void> {
  const spawn: BenchSpawner = deps.spawn ?? ((args, signal) => s.engine.benchRaw(args, signal));
  const readHead = deps.readHead ?? readHeadFromDisk;
  const machine = deps.machine ?? (async () => machineFromHardware(await detectHardwareCached(), availableParallelism()));
  const reload = deps.reload ?? ((path: string) => loadModel(s, path, undefined, { kind: "calibration" }));
  const allowed = (path: string) => insideAny(path, [s.paths.models, ...s.config.modelFolders.map((f) => f.folder)]);

  /** The plain refusal while a game runs, or undefined. */
  const gameRefusal = async (): Promise<{ error: string; he: string; game: true } | undefined> => {
    const apps = (await s.gameSignal?.playing().catch(() => [] as string[])) ?? [];
    if (!apps.length && !s.gameSignal?.blocksLocal()) return undefined;
    const m = gameBlockedMessage(apps);
    return { error: m.en, he: m.he, game: true };
  };
  const noGame = async () => !(await gameRefusal());

  let run: (MoeRunView & { ctrl?: AbortController }) | undefined;
  const view = (): MoeRunView | null => {
    if (!run) return null;
    const { ctrl: _ctrl, ...v } = run;
    return v;
  };
  const build = () => s.engine.status().version ?? "unknown";

  /** Saves settings for a file, keeping its sampling choice. */
  const saveSettings = async (name: string, plan: MoeOffloadPlan["settings"], nCpuMoe?: number): Promise<ModelLoadSettings | string> => {
    const old = s.config.engines.modelSettings[name];
    const next: ModelLoadSettings = { ...plan, ...(nCpuMoe !== undefined ? { cpuMoe: nCpuMoe } : {}), ...(old?.samplingOff ? { samplingOff: true } : {}) };
    const wrong = checkLoadSettings(next);
    if (wrong) return wrong;
    s.config.engines.modelSettings[name] = next;
    return next;
  };

  /**
   * Starts the sweep in the background: unloads the chat model, measures each value, loads the model back.
   *
   * @param path - The GGUF file.
   * @param values - `--n-cpu-moe` values.
   * @param kv - Context memory type.
   * @param plan - With a plan: the best value is saved to the model's settings and tuning line.
   */
  const startSweep = (path: string, values: number[], kv: "f16" | "q8_0" | "q4_0" | undefined, plan?: MoeOffloadPlan): MoeRunView => {
    const ctrl = new AbortController();
    const name = basename(path);
    const before = s.engine.status().running ? s.engine.status().modelPath : undefined;
    const r: NonNullable<typeof run> = { model: name, status: "running", step: 0, steps: values.length, rows: [], startedAt: new Date().toISOString(), ctrl };
    run = r;
    void (async () => {
      try {
        await s.engine.stop();
        const out = await runMoeSweep({
          spawn,
          modelPath: path,
          values,
          ...(kv ? { kv } : {}),
          signal: ctrl.signal,
          allowed: noGame,
          onStep: (st) => {
            r.step = st.done;
            r.rows.push(st.row);
            s.guard.touch("llamacpp");
          },
        });
        if (out.best) r.best = out.best;
        if (out.stoppedEarly) r.gameStopped = true;
        r.status = "done";
        if (plan && out.best) {
          const saved = await saveSettings(name, plan.settings, out.best.nCpuMoe);
          if (typeof saved !== "string") {
            s.config.engines.moeTunings[name] = { at: new Date().toISOString(), build: build(), nCpuMoe: out.best.nCpuMoe, source: "sweep", ...(out.best.tg ? { tg: out.best.tg } : {}), ...(out.best.pp ? { pp: out.best.pp } : {}), fits: plan.fits, rows: out.rows, reason: plan.reason };
            await s.saveConfig();
          }
        }
      } catch (e) {
        r.status = ctrl.signal.aborted ? "stopped" : "failed";
        r.error = (e as Error).message;
      } finally {
        delete r.ctrl;
        if (before && (await noGame())) await reload(before).catch((err) => s.engine.fail(err));
      }
    })();
    return view()!;
  };

  /** Checks the common parts of both POSTs; returns an error reply or the validated path. */
  const check = async (path: unknown): Promise<{ code: number; body: unknown } | undefined> => {
    // A JSON body can hold any type: only text is a path (a number or object would otherwise end in a 500).
    if (typeof path !== "string") return { code: 400, body: { error: "modelPath must be text (the path of a GGUF file)" } };
    if (!allowed(path)) return { code: 400, body: { error: "Only models in KesherAI's models folder or a folder you added can be tuned" } };
    if (!(await looksLikeGguf(path))) return { code: 400, body: { error: "Tuning runs on GGUF files" } };
    return undefined;
  };
  /** The checks that only a benchmark needs: no game, nothing else running. */
  const checkBench = async (): Promise<{ code: number; body: unknown } | undefined> => {
    const game = await gameRefusal();
    if (game) return { code: 409, body: game };
    if (run?.status === "running") return { code: 409, body: { error: "A tuning run is already going." } };
    if (engineBusy(s) || Object.values(s.conversations.activity()).includes("running")) return { code: 409, body: { error: "A chat or self-work is answering now. Tune when it is quiet (the run needs the whole graphics card for a few minutes)." } };
    return undefined;
  };

  app.get<{ Querystring: { path?: string } }>("/api/models/spec-support", async (req, reply) => {
    const path = req.query.path ?? "";
    if (typeof path !== "string") return reply.code(400).send({ error: "path must be text" });
    if (path && !allowed(path)) return reply.code(400).send({ error: "Only models in KesherAI's models folder or a folder you added" });
    const text = await (deps.help ?? (() => s.engine.serverHelp()))().catch(() => "");
    const mtpHead = path ? ((await (deps.mtp ?? mtpLayers)(path).catch(() => 0)) > 0) : false;
    return { ...parseSpecSupport(text), mtpHead, known: text.length > 0 };
  });
  app.get<{ Querystring: { path?: string; want?: string } }>("/api/models/kv-profile", async (req, reply) => {
    const path = req.query.path ?? "";
    const bad = await check(path);
    if (bad) return reply.code(bad.code).send(bad.body);
    const head = await loadMoeHeader(path, readHead).catch(() => undefined);
    if (!head?.ok) return reply.code(400).send({ error: "The model's header could not be read." });
    const size = (await readHead(path, 0).catch(() => undefined))?.size ?? 0;
    const want = Math.min(1 << 21, Math.max(1024, Number(req.query.want) || 32768));
    const budget = await (deps.budget ?? (async () => budgetOf(await detectHardwareCached())))();
    const p = kvProfile(head.header, size, budget, want);
    if (!p) return reply.code(400).send({ error: "The header does not give the layer and attention sizes, so the context memory cannot be worked out." });
    const kv = s.config.engines.modelSettings[basename(path)]?.kv ?? "f16";
    return { ...p, current: kv };
  });
  app.get("/api/models/moe-catalog", async () => {
    const m = await machine();
    // Apple: one shared memory, so nothing is "offloaded"; no card: all from RAM.
    return markMoeCatalog(m.kind === "apple" ? m.ramGb : m.kind === "cpu" ? 0 : m.vramGb, m.kind === "apple" ? 0 : m.ramGb);
  });
  app.get("/api/models/moe-tune", async () => ({ saved: s.config.engines.moeTunings, build: build(), run: view() }));

  app.post<{ Body: { modelPath?: string; values?: number[] } }>("/api/models/moe-bench", async (req, reply) => {
    const path = req.body?.modelPath ?? "";
    const bad = (await check(path)) ?? (await checkBench());
    if (bad) return reply.code(bad.code).send(bad.body);
    const head = await loadMoeHeader(path, readHead).catch(() => undefined);
    if (!head?.ok || !isMoeHeader(head.header)) return reply.code(400).send({ error: "This is not a mixture-of-experts model, or its header could not be read." });
    const asked = Array.isArray(req.body?.values) ? req.body.values.filter((v) => Number.isInteger(v) && v >= 0 && v <= head.header.blockCount).slice(0, 8) : [];
    const values = asked.length ? [...new Set(asked)] : sweepValues(Math.floor(head.header.blockCount / 2), head.header.blockCount);
    // Two clicks can pass the checks above together (they await): look again right before the start, with no await between.
    if (run?.status === "running") return reply.code(409).send({ error: "A tuning run is already going." });
    return { run: startSweep(path, values, undefined) };
  });
  app.post("/api/models/moe-bench/stop", async () => {
    run?.ctrl?.abort();
    return { run: view() };
  });

  app.post<{ Body: { modelPath?: string; sweep?: boolean; ctx?: number } }>("/api/models/moe-tune", async (req, reply) => {
    const path = req.body?.modelPath ?? "";
    const bad = await check(path);
    if (bad) return reply.code(bad.code).send(bad.body);
    const sweep = req.body?.sweep === true;
    // The sweep needs the checks first, so a refused click changes nothing. Planning alone loads no model.
    if (sweep) {
      const busy = await checkBench();
      if (busy) return reply.code(busy.code).send(busy.body);
    }
    const head = await loadMoeHeader(path, readHead).catch(() => undefined);
    if (!head?.ok) return reply.code(400).send({ error: "The model file's header could not be read.", reason: head?.error ?? "unreadable" });
    if (!isMoeHeader(head.header)) return reply.code(400).send({ error: "This model is not a mixture-of-experts model; there is nothing to tune.", dense: true });
    const ctx = Number.isInteger(req.body?.ctx) && req.body!.ctx! >= 512 ? req.body!.ctx! : undefined;
    const plan = planMoeOffload(head.header, await machine(), ctx ? { ctx } : {});
    const name = basename(path);
    const saved = await saveSettings(name, plan.settings);
    if (typeof saved === "string") return reply.code(400).send({ error: saved });
    s.config.engines.moeTunings[name] = { at: new Date().toISOString(), build: build(), nCpuMoe: plan.nCpuMoe, source: "plan", fits: plan.fits, rows: [], reason: plan.reason };
    await s.saveConfig();
    if (sweep && run?.status === "running") return reply.code(409).send({ error: "A tuning run is already going.", settings: saved });
    const runView = sweep ? startSweep(path, sweepValues(plan.nCpuMoe, head.header.blockCount), plan.settings.kv, plan) : null;
    return { plan: { nCpuMoe: plan.nCpuMoe, flags: plan.flags, fits: plan.fits, reason: plan.reason }, settings: saved, run: runView };
  });
}
