/**
 * The decision model (Nemotron 3.5 Decision 8B, 18.12): a prompt and a list of options in, a probability per option out.
 * It runs on the built-in llama.cpp engine in a slot of its own (like the vision models, vision-service.ts), so the
 * chat's model stays loaded.
 *
 * - Nothing downloads by itself: installs start from the Install button (installables.ts) or the Models screen.
 * - Nothing loads at app start: the slot starts at the first decide call and unloads after {@link DECIDE_IDLE_MS}.
 * - A decide call is refused while a game runs, and outside the local-model hours (quick-ask.ts's rules).
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { listHubFiles, type DownloadManager, type HubFile } from "@kesher/downloads";
import { DECISION_MODELS, decidePrompt, optionProbabilities, type DecideAnswer, type DecideInput, type DecisionModel } from "@kesher/shared";
import { LlamaEngine, freePort, waitForDownload } from "./llamacpp.js";
import { pickHubFile, savedName, type VisionEngine } from "./vision-service.js";

/** The decision slot unloads after this long without a call. */
export const DECIDE_IDLE_MS = 5 * 60_000;
/** The folder under the models folder the decision models are saved in. */
export const DECISION_FOLDER = "decision";

/** Why a decide call was refused (the route answers 409 with it). */
export class DecideBlocked extends Error {
  /**
   * @param reason - The machine-readable reason.
   * @param message - The reason in words.
   */
  constructor(readonly reason: "game" | "hours" | "not-installed", message: string) {
    super(message);
  }
}

/** What the service needs from the app. */
export interface DecisionDeps {
  paths: { models: string; engines: string };
  config: { huggingFaceToken?: string; engines: { llamaVersion?: string } };
  downloads: DownloadManager;
  /** The installed llama-server, if any. */
  binary: () => string | undefined;
  /**
   * Whether a local model may run now (no game, inside the local-model hours or small enough for the daytime).
   *
   * @param bytes - The model file's size.
   * @returns undefined when it may, else why not.
   */
  blocked: (bytes: number) => Promise<"game" | "hours" | undefined>;
  /** Makes a llama.cpp server (tests pass a fake). */
  makeEngine?: (port: number) => VisionEngine;
  /** Reads a repository's file list (tests pass a fake). */
  listFiles?: (repo: string) => Promise<HubFile[]>;
  /** The HTTP client for the slot (tests pass a fake model). */
  fetch?: typeof fetch;
}

/** The decision models of one app. */
export class DecisionService {
  private engine: VisionEngine | undefined;
  private loaded: string | undefined;
  private loading: Promise<void> | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private readonly installing = new Set<string>();
  private lastError: string | undefined;

  /** @param d - What it needs from the app. */
  constructor(private readonly d: DecisionDeps) {}

  /** Where the decision models are saved. */
  dir(): string {
    return join(this.d.paths.models, DECISION_FOLDER);
  }

  /**
   * The model's GGUF file on disk, if it is installed.
   *
   * @param m - The model.
   */
  async file(m: DecisionModel): Promise<string | undefined> {
    const re = new RegExp(m.filePattern, "i");
    for (const repo of m.ggufRepos) {
      const folder = join(this.dir(), ...repo.split("/"));
      if (!existsSync(folder)) continue;
      const hit = (await readdir(folder).catch(() => [] as string[])).find((f) => re.test(f));
      if (hit) return join(folder, hit);
    }
    return undefined;
  }

  /** Ids of the installed models. */
  async installed(): Promise<string[]> {
    const have = await Promise.all(DECISION_MODELS.map(async (m) => ((await this.file(m)) ? m.id : "")));
    return have.filter(Boolean);
  }

  /** Whether a model is downloading now. */
  busy(id: string): boolean {
    return this.installing.has(id);
  }

  /** The last install failure, in words. */
  error(): string | undefined {
    return this.lastError;
  }

  private list(repo: string): Promise<HubFile[]> {
    return this.d.listFiles ? this.d.listFiles(repo) : listHubFiles(repo, { ...(this.d.config.huggingFaceToken ? { token: this.d.config.huggingFaceToken } : {}) });
  }

  /** The first GGUF repository with a file the catalog's pattern picks. */
  private async source(m: DecisionModel): Promise<{ repo: string; file: HubFile } | undefined> {
    for (const repo of m.ggufRepos) {
      const files = await this.list(repo).catch(() => undefined);
      const file = files && pickHubFile(files, m.filePattern);
      if (file) return { repo, file };
    }
    return undefined;
  }

  /**
   * Downloads the model with the app's download manager (only when the user asked: the Install button).
   *
   * @param m - The model.
   */
  async install(m: DecisionModel): Promise<void> {
    if (this.installing.has(m.id) || (await this.file(m))) return;
    this.installing.add(m.id);
    this.lastError = undefined;
    try {
      const src = await this.source(m);
      if (!src) throw new Error(`No GGUF of ${m.name} was found (${m.ggufRepos.join(", ")}). Use the WSL2/vLLM path in docs/RESEARCH_LOG.md.`);
      const folder = join(this.dir(), ...src.repo.split("/"));
      await mkdir(folder, { recursive: true });
      const job = this.d.downloads.enqueue({ url: src.file.url, dest: join(folder, savedName(src.file.path, false)), size: src.file.size, ...(src.file.sha256 ? { sha256: src.file.sha256 } : {}), label: `${m.name} · ${src.file.path}` });
      await waitForDownload(this.d.downloads, job.id);
    } catch (err) {
      this.lastError = (err as Error).message;
      throw err;
    } finally {
      this.installing.delete(m.id);
    }
  }

  /** The download size in GB from the repository, or the catalog's figure. */
  async sizeGb(m: DecisionModel): Promise<number> {
    const src = await this.source(m).catch(() => undefined);
    return src ? src.file.size / 1024 ** 3 : m.sizeGb;
  }

  /** @returns Which model the slot holds now. */
  status(): { loaded?: string } {
    return this.loaded ? { loaded: this.loaded } : {};
  }

  /** Frees the graphics card memory the slot holds. */
  async unload(): Promise<void> {
    if (this.idle) clearTimeout(this.idle);
    this.idle = undefined;
    const e = this.engine;
    this.engine = undefined;
    this.loaded = undefined;
    await e?.stop("decision model unused");
  }

  private async load(m: DecisionModel, path: string): Promise<void> {
    if (this.loaded === m.id && this.engine) return;
    while (this.loading) await this.loading.catch(() => undefined);
    if (this.loaded === m.id && this.engine) return;
    this.loading = (async () => {
      await this.unload();
      const port = await freePort();
      const binary = this.d.binary();
      if (!this.d.makeEngine && !binary) throw new Error("Install the built-in chat engine first (Models → Chat).");
      const engine =
        this.d.makeEngine?.(port) ??
        new LlamaEngine({
          label: "decision",
          dir: this.d.paths.engines,
          binaryPath: binary!,
          ...(this.d.config.engines.llamaVersion ? { version: this.d.config.engines.llamaVersion } : {}),
          port,
          args: ["-c", "4096", "--flash-attn", "on"],
          parallel: 1,
          mtpDraft: 0,
        });
      await engine.load(path, { kind: "request", by: "a decide call" });
      this.engine = engine;
      this.loaded = m.id;
    })();
    try {
      await this.loading;
    } finally {
      this.loading = undefined;
    }
  }

  /**
   * One decision: loads the model on first use, asks for the first token's log-probabilities over the options'
   * letters, and answers each option's probability. Restarts the idle timer.
   *
   * @param input - The prompt, the options and optionally the model.
   * @param signal - Stops the call.
   * @throws DecideBlocked when the model is not installed, a game runs, or it is outside the local-model hours.
   */
  async decide(input: DecideInput, signal?: AbortSignal): Promise<DecideAnswer> {
    const started = Date.now();
    const have = await this.installed();
    const m = DECISION_MODELS.find((x) => (input.model ? x.id === input.model : have.includes(x.id)));
    const path = m && (await this.file(m));
    if (!m || !path) throw new DecideBlocked("not-installed", `${(m ?? DECISION_MODELS[0]!).name} is not installed (Models → Decision, or the Install button).`);
    const bytes = (await stat(path).catch(() => undefined))?.size ?? 0;
    const why = await this.d.blocked(bytes);
    if (why === "game") throw new DecideBlocked("game", "A game is running: local models do not load now.");
    if (why === "hours") throw new DecideBlocked("hours", "Outside the local-model hours (Settings → quick answers, or kesher_quick_large).");
    await this.load(m, path);
    const e = this.engine!;
    if (this.idle) clearTimeout(this.idle);
    try {
      const res = await (this.d.fetch ?? fetch)(`${e.baseUrl.replace(/\/$/, "")}/v1/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${e.apiKey}` },
        body: JSON.stringify({ prompt: decidePrompt(input.prompt, input.options), max_tokens: 1, temperature: 0, logprobs: Math.max(20, input.options.length), n_probs: Math.max(20, input.options.length) }),
        ...(signal ? { signal } : {}),
      });
      if (!res.ok) throw new Error(`The decision model answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const probabilities = optionProbabilities(input.options, topTokens(await res.json()));
      const best = probabilities.reduce((a, b) => (b.p > a.p ? b : a)).option;
      return { model: m.id, probabilities, best, ms: Date.now() - started };
    } finally {
      this.idle = setTimeout(() => void this.unload(), DECIDE_IDLE_MS);
      this.idle.unref?.();
    }
  }
}

/**
 * The first token's top log-probabilities from a completion, in either shape llama-server and vLLM give:
 * OpenAI's legacy `logprobs.top_logprobs[0]` (token → logprob) or the newer `logprobs.content[0].top_logprobs`.
 *
 * @param body - The completion's JSON.
 */
export function topTokens(body: unknown): Array<{ token: string; logprob: number }> {
  const lp = (body as { choices?: Array<{ logprobs?: { top_logprobs?: Array<Record<string, number>>; content?: Array<{ top_logprobs?: Array<{ token: string; logprob: number }> }> } }> })?.choices?.[0]?.logprobs;
  const legacy = lp?.top_logprobs?.[0];
  if (legacy && typeof legacy === "object") return Object.entries(legacy).map(([token, logprob]) => ({ token, logprob }));
  return lp?.content?.[0]?.top_logprobs ?? [];
}

const services = new WeakMap<object, DecisionService>();

/**
 * The app's decision service (made on first ask; making it loads nothing).
 *
 * @param key - The app's services object.
 * @param make - Makes it when there is none yet.
 */
export function decisionServiceOf(key: object, make: () => DecisionService): DecisionService {
  let v = services.get(key);
  if (!v) services.set(key, (v = make()));
  return v;
}
