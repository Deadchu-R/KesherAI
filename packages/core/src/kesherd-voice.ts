/**
 * The local voice programs, run by kesherd (design D5, docs/KESHERD.md, "The voice runs"): only with
 * `kesherd.enabled` on. kesherd builds every command line itself; the app sends names and data, and leaves recordings
 * in kesherd's `<data>/kesherd/voice`. Anything it cannot use (off, not running, refused, a failed program) is
 * undefined, and the app runs the program itself as before. The one exception is the voice engine's setup: once it
 * started, the app shows how it ended and never runs it again by itself.
 */
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { askKesherdFor, askKesherdStore, kesherdStoreSource } from "./kesherd-port.js";
import type { KesherServices } from "./services.js";

type Services = Pick<KesherServices, "config" | "paths" | "kesherd">;

/** Each follow waits this long for the run's end, inside the request's 5 s limit. */
const WAIT_SECONDS = 4;
/** After this many answers that cannot be read, the run is given up on. */
const LOST = 3;
/** Longer than any program's own limit in kesherd (the setup: four steps of an hour). */
const MAX_MS = 5 * 3600_000;
/** A training is followed as long as kesherd lets it run (train_runs.rs). */
const TRAIN_MS = 12 * 3600_000;

/** How a voice program ended, as `GET /v1/runs` answers in `voice`; `code` is null when it was stopped. */
export interface VoiceResult {
  code: number | null;
  stdout?: string;
  stderr?: string;
  tail?: string;
  /** A training run: the GGUF file it made, in the run's own folder (empty when there is none). */
  gguf?: string;
}

/** `not-started`: the app does the work. `lost`: it started and its end is not known. */
export type VoiceRun = "not-started" | "lost" | VoiceResult;

/** A recording's model and what is asked of whisper. */
export interface WhisperAsk {
  model: "he" | "turbo" | "small";
  mode: "text" | "timed" | "words" | "detect";
  language?: string;
}

/** The voice programs in kesherd. */
export class KesherdVoice {
  /** @param services - The services now (kesherd's link is set after start-up). */
  constructor(private readonly services: () => Services) {}

  private get on() {
    return this.services().config?.kesherd?.enabled === true;
  }

  private folder() {
    return join(this.services().paths.root, "kesherd", "voice");
  }

  private async ask<T>(path: string, body?: unknown): Promise<T | undefined> {
    const text = await askKesherdFor(path, this.services(), undefined, body === undefined ? undefined : { method: "POST", body });
    try {
      return text === undefined ? undefined : (JSON.parse(text) as T);
    } catch {
      return undefined;
    }
  }

  /**
   * Starts a training: its 409 means kesherd is still training, so it is not "not-started".
   *
   * @throws Error on a 409, or when it is not known whether the training started.
   */
  private async startTraining(body: unknown): Promise<{ run?: unknown } | undefined> {
    const to = kesherdStoreSource(this.services())();
    if (!to) return undefined;
    const answer = await askKesherdStore("POST", "/v1/runs", body, this.services().paths.root, to).catch(() => {
      throw new Error("The connection to the training was lost. Look at the trainer's state before you train again.");
    });
    if (answer?.status === 409) throw new Error("kesherd is still training. Wait for it to finish.");
    try {
      return answer && (JSON.parse(answer.body) as { run?: unknown });
    } catch {
      return undefined;
    }
  }

  /** Starts a run and follows it to its end. */
  private async run(body: { kind: string } & Record<string, unknown>, progress?: (done: number, total: number) => void, signal?: AbortSignal, max = MAX_MS): Promise<VoiceRun> {
    const run = (await (body.kind === "chat-train" ? this.startTraining(body) : this.ask<{ run?: unknown }>("/v1/runs", body)))?.run;
    if (typeof run !== "number") return "not-started";
    const until = Date.now() + max;
    for (let lost = 0; lost < LOST && Date.now() < until && !signal?.aborted; ) {
      const at = await this.ask<{ state?: unknown; folders?: number; bytes?: number; voice?: VoiceResult }>(`/v1/runs?run=${run}&wait=${WAIT_SECONDS}`);
      if (at?.state === "done" && at.voice) return at.voice;
      if (at?.state === "failed" || at?.state === "cancelled") return "lost";
      if (at?.state !== "running") lost++;
      else if (at.folders && at.bytes) progress?.(at.folders, at.bytes);
    }
    await this.ask("/v1/runs/cancel", { run });
    return "lost";
  }

  /**
   * whisper-cli on a recording.
   *
   * @returns What it printed; undefined when the app must run it itself.
   */
  async whisper(audio: Buffer, ext: string, ask: WhisperAsk): Promise<{ stdout: string; stderr: string } | undefined> {
    if (!this.on) return undefined;
    const name = `${randomUUID()}${/^\.(wav|mp3|flac|ogg)$/i.test(ext) ? ext.toLowerCase() : ".wav"}`;
    const file = join(this.folder(), name);
    try {
      await mkdir(this.folder(), { recursive: true });
      await writeFile(file, audio);
      const end = await this.run({ kind: "whisper", audio: name, ...ask });
      return typeof end === "object" && end.code === 0 ? { stdout: end.stdout ?? "", stderr: end.stderr ?? "" } : undefined;
    } catch {
      return undefined;
    } finally {
      await rm(file, { force: true }).catch(() => undefined);
    }
  }

  /**
   * Chatterbox reading a script.
   *
   * @returns The speech as WAV; undefined when the app must speak itself.
   */
  async say(ask: { voice: string; text: string; lang: string; parts: string[]; pauses: number[] }, progress?: (done: number, total: number) => void): Promise<Buffer | undefined> {
    if (!this.on) return undefined;
    const out = `${randomUUID()}.wav`;
    const file = join(this.folder(), out);
    try {
      await mkdir(this.folder(), { recursive: true });
      const end = await this.run({ kind: "voice-say", ...ask, out }, progress);
      return typeof end === "object" && end.code === 0 ? await readFile(file) : undefined;
    } catch {
      return undefined;
    } finally {
      await rm(file, { force: true }).catch(() => undefined);
    }
  }

  /**
   * The computer's own voice, into `target` (without its extension).
   *
   * @returns The file written; undefined when the app must speak itself.
   */
  async systemVoice(text: string, target: string, platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
    if (!this.on) return undefined;
    const ext = platform === "darwin" ? ".aiff" : ".wav";
    const out = `${randomUUID()}${ext}`;
    const file = join(this.folder(), out);
    try {
      await mkdir(this.folder(), { recursive: true });
      const end = await this.run({ kind: "system-voice", text, out });
      if (typeof end !== "object" || end.code !== 0) return undefined;
      await copyFile(file, `${target}${ext}`);
      return `${target}${ext}`;
    } catch {
      return undefined;
    } finally {
      await rm(file, { force: true }).catch(() => undefined);
    }
  }

  /**
   * Sets Chatterbox up, or with `hebrew` installs the Hebrew voice's packages (uv must be installed already).
   *
   * @returns False when the app must do it itself (nothing started).
   * @throws Error when it started and did not end well: it is not run again by itself.
   */
  async install(progress?: (step: number, steps: number) => void, hebrew?: { nvidia: boolean }): Promise<boolean> {
    if (!this.on) return false;
    const end = await this.run({ kind: "voice-install", ...(hebrew ? { engine: "f5", ...hebrew } : {}) }, progress);
    if (end === "not-started") return false;
    if (end === "lost") throw new Error("The connection to the setup was lost. Look at the voice engine's state and tap Set it up again if it is not ready.");
    if (end.code !== 0) throw new Error(`The setup stopped. ${(end.tail ?? "").trim().split("\n").slice(-3).join(" ")}`.trim());
    return true;
  }

  /**
   * Trains a chat model's LoRA with the app's unsloth script (K101).
   *
   * @param ask - Plain names: the result `name`, a `dataset` in the datasets folder and a `base` from CHAT_BASES.
   * @param signal - Aborted by stop: the run is cancelled.
   * @returns The GGUF it made (undefined when there is none); "not-started" when the app must train itself.
   * @throws Error when it started and did not end well (it is not run again by itself), or kesherd is still training.
   */
  async train(ask: { name: string; dataset: string; base: string; steps?: number; rank?: number }, signal?: AbortSignal): Promise<string | undefined> {
    if (!this.on) return "not-started";
    const end = await this.run({ kind: "chat-train", ...ask }, undefined, signal, TRAIN_MS);
    if (end === "not-started") return "not-started";
    if (signal?.aborted) throw new Error("Stopped.");
    if (end === "lost") throw new Error("The connection to the training was lost. Look at the trainer's state before you train again.");
    if (end.code !== 0) throw new Error(`The training stopped. ${(end.tail ?? "").trim().split("\n").slice(-3).join(" ")}`.trim());
    return end.gguf ? join(this.services().paths.root, "kesherd", "train", ask.name, "gguf", end.gguf) : undefined;
  }
}
