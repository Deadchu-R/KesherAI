import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { copyFile, mkdir, realpath, stat } from "node:fs/promises";
import { basename, extname, join, relative, isAbsolute } from "node:path";
import { slug } from "./training.js";

/**
 * A safe runner for training jobs of any kind (Train models, "plug the result into a category").
 *
 * The runner knows three things and does no training itself:
 * 1. what each kind needs and which category its result belongs to ({@link KIND_SPECS}),
 * 2. whether this computer can do it right now ({@link supportFor}: graphics memory, a trainer engine, no game running),
 * 3. how to run a job safely: one at a time, a dry run that changes nothing, a stop, and a result that is copied into the
 *    category's folder only when it is a file of the expected type that the trainer made inside its own work folder.
 *
 * The training itself is a {@link TrainRunner} given to the constructor (a real one needs a GPU; tests use a fake).
 * Nothing loads at start: a runner's engine starts when the job starts, and a job never starts while a game runs.
 */

/** A place in KesherAI where a trained result shows up as something to pick. */
export type TrainCategory = "images" | "chat" | "knowledge" | "audio";

/** The kinds this runner can describe (the page also shows kinds that have their own flow). */
export type RunKindId = "image-lora" | "chat-lora" | "embeddings" | "music-lora";

/** What one kind needs, and where its result goes. */
export interface KindSpec {
  id: RunKindId;
  category: TrainCategory;
  /** Graphics memory (NVIDIA), in GB. */
  minVramGb: number;
  /** What the training learns from. */
  dataset: "pictures" | "chat-jsonl" | "pairs-jsonl" | "audio";
  /** File types the result may have (lower case, with the dot). */
  ext: string[];
  /** Steps shown in a dry run (plain words, he/en by the page through `key`). */
  steps: string[];
}

/** The kinds and what they need. Music and embeddings are listed so the page can say what is missing for them. */
export const KIND_SPECS: Record<RunKindId, KindSpec> = {
  "image-lora": { id: "image-lora", category: "images", minVramGb: 8, dataset: "pictures", ext: [".safetensors"], steps: ["prepare", "train", "plug"] },
  "chat-lora": { id: "chat-lora", category: "chat", minVramGb: 8, dataset: "chat-jsonl", ext: [".gguf"], steps: ["prepare", "train", "export", "plug"] },
  embeddings: { id: "embeddings", category: "knowledge", minVramGb: 6, dataset: "pairs-jsonl", ext: [".gguf", ".safetensors"], steps: ["prepare", "train", "export", "plug"] },
  "music-lora": { id: "music-lora", category: "audio", minVramGb: 12, dataset: "audio", ext: [".safetensors"], steps: ["prepare", "train", "plug"] },
};

/** What this computer offers right now. */
export interface Hardware {
  /** Graphics memory of the biggest NVIDIA card, in GB (0 when none). */
  vramGb: number;
  /** A game is running (a training would slow it down). */
  gameRunning: boolean;
  /** Which trainers are installed and ready to run. */
  engines: Partial<Record<RunKindId, boolean>>;
}

/** Why a kind cannot run now. Codes, so the page words them in Hebrew and English. */
export type Blocker = "gpu" | "engine" | "game";

/** One look at whether a kind can run here. */
export interface Support {
  supported: boolean;
  blockers: Blocker[];
  /** Graphics memory the kind needs, so the page can say "needs 8 GB, this card has 6 GB". */
  needVramGb: number;
}

/**
 * Whether a kind can run on this computer now.
 * @param spec - The kind.
 * @param hw - The computer.
 */
export function supportFor(spec: KindSpec, hw: Hardware): Support {
  const blockers: Blocker[] = [];
  if (hw.vramGb < spec.minVramGb) blockers.push("gpu");
  if (!hw.engines[spec.id]) blockers.push("engine");
  if (hw.gameRunning) blockers.push("game");
  return { supported: blockers.length === 0, blockers, needVramGb: spec.minVramGb };
}

/** A job request. */
export interface RunRequest {
  kind: RunKindId;
  /** The name of the result (made safe for a file name). */
  name: string;
  /** The dataset: a path inside the dataset folder, or a folder of pictures/audio. */
  dataset: string;
  steps?: number;
  /** A dry run: check everything and say what would happen, change nothing. */
  dryRun?: boolean;
}

/** What a dry run says. */
export interface RunPlan {
  kind: RunKindId;
  name: string;
  category: TrainCategory;
  /** The folder the result is copied into. */
  destination: string;
  steps: string[];
  support: Support;
  /** Problems with the request itself (empty name, dataset outside its folder). */
  problems: string[];
}

/** One job. */
export interface RunJob {
  id: string;
  kind: RunKindId;
  name: string;
  category: TrainCategory;
  status: "running" | "done" | "error" | "stopped";
  startedAt: string;
  finishedAt?: string;
  /** The result, as a file name in the category's folder. */
  file?: string;
  message?: string;
  /** Last lines the trainer said (at most {@link LOG_LINES}). */
  log: string[];
}

/** Lines of log kept per job. */
export const LOG_LINES = 40;

/** What a trainer gets and gives. It runs the real training (or a fake in tests) and returns the file it made. */
export interface TrainRunner {
  /**
   * Trains.
   * @param ctx.dataset - The checked dataset path.
   * @param ctx.workDir - A folder only for this job; the result must be inside it.
   * @param ctx.signal - Aborted by stop.
   * @param ctx.log - Reports a line of progress.
   * @returns The path of the file it made.
   */
  run(ctx: { dataset: string; workDir: string; name: string; steps: number; signal: AbortSignal; log: (line: string) => void }): Promise<string>;
}

/** What the runner needs from KesherAI. */
export interface RunnerDeps {
  hardware: () => Promise<Hardware>;
  /** The folder a category's results go into (the one the category's own page reads). */
  categoryDir: (c: TrainCategory) => string;
  /** The folder of datasets; a request may only name something inside it. */
  datasetRoot: () => string;
  /** A scratch folder for jobs. */
  workRoot: () => string;
  /** A trainer per kind; a kind without one is "engine missing". */
  runners: Partial<Record<RunKindId, TrainRunner>>;
}

/** Is `child` inside `parent` (after resolving both)? */
function inside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Runs training jobs one at a time and plugs each result into its category. */
export class TrainingRunner {
  private jobs: RunJob[] = [];
  private abort?: AbortController;

  /** @param deps - Hardware, folders and the trainers. */
  constructor(private readonly deps: RunnerDeps) {}

  /** @returns Every kind with whether it can run here now. */
  async catalog(): Promise<Array<KindSpec & { support: Support; destination: string }>> {
    const hw = await this.hardware();
    return Object.values(KIND_SPECS).map((s) => ({ ...s, support: supportFor(s, hw), destination: this.deps.categoryDir(s.category) }));
  }

  /** @returns The jobs, newest first. */
  list(): RunJob[] {
    return [...this.jobs].reverse();
  }

  /** The hardware, with "has a trainer" filled from the trainers given (an engine without a runner cannot run). */
  private async hardware(): Promise<Hardware> {
    const hw = await this.deps.hardware();
    const engines: Hardware["engines"] = {};
    for (const id of Object.keys(KIND_SPECS) as RunKindId[]) engines[id] = !!this.deps.runners[id] && hw.engines[id] !== false;
    return { ...hw, engines };
  }

  /**
   * Checks a request and says what would happen. Changes nothing, starts nothing.
   * @param req - The request (its dryRun flag is ignored here).
   */
  async plan(req: RunRequest): Promise<RunPlan> {
    // Own keys only: "constructor" or "__proto__" are not kinds (security scan after 0.6.608).
    const spec = Object.hasOwn(KIND_SPECS, req.kind) ? KIND_SPECS[req.kind] : undefined;
    if (!spec) throw new Error("Unknown kind of training.");
    const problems: string[] = [];
    const name = slug(req.name);
    if (!req.name.trim()) problems.push("name");
    const dataset = await this.checkDataset(req.dataset).catch(() => undefined);
    if (!dataset) problems.push("dataset");
    return { kind: spec.id, name, category: spec.category, destination: this.deps.categoryDir(spec.category), steps: spec.steps, support: supportFor(spec, await this.hardware()), problems };
  }

  /** The dataset path when it exists and is inside the dataset folder (symbolic links resolved), else an error. */
  private async checkDataset(path: string): Promise<string> {
    const root = await realpath(this.deps.datasetRoot());
    const real = await realpath(path);
    if (!inside(root, real)) throw new Error("The dataset must be inside the datasets folder.");
    await stat(real);
    return real;
  }

  /**
   * Starts a job (or only plans it when `req.dryRun`).
   * @returns The plan for a dry run, else the job (still running; poll {@link list}).
   * @throws Error when the request has problems, the computer cannot run it, or a job is already running.
   */
  async start(req: RunRequest): Promise<RunPlan | RunJob> {
    const plan = await this.plan(req);
    if (req.dryRun) return plan;
    if (plan.problems.length) throw new Error(`Check the ${plan.problems.join(" and ")}.`);
    if (!plan.support.supported) throw new Error(`This computer cannot train this now (${plan.support.blockers.join(", ")}).`);
    if (this.jobs.some((j) => j.status === "running")) throw new Error("A training is already running; wait for it to finish.");
    const runner = this.deps.runners[req.kind]!;
    const dataset = await this.checkDataset(req.dataset);
    const spec = KIND_SPECS[req.kind];
    const workDir = join(this.deps.workRoot(), randomUUID());
    await mkdir(workDir, { recursive: true });
    const job: RunJob = { id: randomUUID(), kind: spec.id, name: plan.name, category: spec.category, status: "running", startedAt: new Date().toISOString(), log: [] };
    this.jobs.push(job);
    const abort = (this.abort = new AbortController());
    const log = (line: string) => void (job.log.push(line.slice(0, 300)), job.log.length > LOG_LINES && job.log.splice(0, job.log.length - LOG_LINES));
    void runner
      .run({ dataset, workDir, name: plan.name, steps: Math.max(10, Math.min(20_000, Math.round(Number.isFinite(req.steps) ? req.steps! : 600))), signal: abort.signal, log })
      .then(async (made) => {
        job.file = await this.plug(spec, made, workDir, plan.name);
        Object.assign(job, { status: "done", finishedAt: new Date().toISOString() });
      })
      .catch((e: Error) => Object.assign(job, { status: abort.signal.aborted ? "stopped" : "error", finishedAt: new Date().toISOString(), message: e.message }));
    return job;
  }

  /**
   * Copies a trainer's result into its category. Only a file of an allowed type inside the job's own work folder
   * goes in, and an existing file is never overwritten (a number is added).
   * @returns The file name in the category folder.
   */
  private async plug(spec: KindSpec, made: string, workDir: string, name: string): Promise<string> {
    const real = await realpath(made);
    if (!inside(await realpath(workDir), real)) throw new Error("The trainer's result is outside its work folder; not used.");
    const ext = extname(real).toLowerCase();
    if (!spec.ext.includes(ext)) throw new Error(`The trainer made a ${basename(real)}, expected ${spec.ext.join(" or ")}.`);
    const dir = this.deps.categoryDir(spec.category);
    await mkdir(dir, { recursive: true });
    let file = `${name}${ext}`;
    for (let n = 2; await stat(join(dir, file)).then(() => true, () => false); n++) file = `${name}-${n}${ext}`;
    // Never over a file that appeared since the check (or a link planted there).
    await copyFile(real, join(dir, file), fsConstants.COPYFILE_EXCL);
    return file;
  }

  /** Stops the running job. */
  stop(): void {
    this.abort?.abort();
  }
}
