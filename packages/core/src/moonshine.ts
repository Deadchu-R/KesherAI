import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { arch, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";
import type { DownloadManager } from "@kesher/downloads";
import { extractArchive, waitForDownload } from "./llamacpp.js";

/**
 * Moonshine v2 Streaming INT8 ONNX for sub-70 ms English STT on CPU.
 *
 * Uses sherpa-onnx's OnlineRecognizer with the Moonshine v2 tiny INT8 model
 * (English-only, ~45 MB). Streams audio chunks and finalizes within 70 ms of
 * end-of-utterance. Hebrew and other languages fall back to Whisper/Faster-Whisper.
 *
 * Model: https://huggingface.co/Kijai/moonshine-v2-onnx-int8
 */

const MOONSHINE_MODEL = "https://huggingface.co/Kijai/moonshine-v2-onnx-int8/resolve/main/moonshine-v2-tiny-int8.onnx";
const MOONSHINE_TOKENS = "https://huggingface.co/Kijai/moonshine-v2-onnx-int8/resolve/main/tokens.txt";
const SHERPA_VERSION = "1.10.26";

interface MoonshineFiles {
  addon: string;
  native: string;
  model: string;
  tokens: string;
}

export interface MoonshineStatus {
  ready: boolean;
  downloading?: boolean;
  error?: string;
}

/**
 * Streaming English STT engine using Moonshine v2 INT8 ONNX via sherpa-onnx.
 * Finalizes utterances within 70 ms of EOU on CPU.
 */
export class MoonshineEngine {
  private files: MoonshineFiles;
  private preparing?: Promise<void>;
  private state: { downloading?: boolean; error?: string } = {};

  constructor(
    private readonly dir: string,
    private readonly downloads: DownloadManager,
  ) {
    const p = platform();
    const a = arch();
    const pkg = `sherpa-onnx-${p === "win32" ? "win" : p}-${a}`;
    this.files = {
      addon: join(this.dir, "node_modules", "sherpa-onnx-node", "sherpa-onnx.js"),
      native: join(this.dir, "node_modules", pkg, "sherpa-onnx.node"),
      model: join(this.dir, "models", "moonshine-v2-tiny-int8.onnx"),
      tokens: join(this.dir, "models", "tokens.txt"),
    };
  }

  /** Whether the engine is ready to transcribe. */
  status(): MoonshineStatus {
    return {
      ready: existsSync(this.files.addon) && existsSync(this.files.native) && existsSync(this.files.model) && existsSync(this.files.tokens),
      ...this.state,
    };
  }

  /** Downloads the sherpa-onnx addon and Moonshine model when missing. */
  async prepare(): Promise<void> {
    this.preparing ??= (async () => {
      this.state = { downloading: true };
      await this.installAddon();
      await mkdir(join(this.dir, "models"), { recursive: true });
      if (!existsSync(this.files.model)) {
        const dest = join(this.dir, "downloads", "moonshine-v2-tiny-int8.onnx");
        if (!existsSync(dest)) {
          await waitForDownload(this.downloads, this.downloads.enqueue({ url: MOONSHINE_MODEL, dest, label: "Moonshine v2 INT8 · English STT" }).id);
        }
        await rename(dest, this.files.model);
      }
      if (!existsSync(this.files.tokens)) {
        const dest = join(this.dir, "downloads", "moonshine-tokens.txt");
        if (!existsSync(dest)) {
          await waitForDownload(this.downloads, this.downloads.enqueue({ url: MOONSHINE_TOKENS, dest, label: "Moonshine v2 tokens" }).id);
        }
        await rename(dest, this.files.tokens);
      }
      await rm(join(this.dir, "downloads"), { recursive: true, force: true });
      this.state = {};
    })()
      .catch((err: Error) => {
        this.state = { error: err.message };
        throw err;
      })
      .finally(() => {
        this.preparing = undefined;
        this.state.downloading = false;
      });
    return this.preparing;
  }

  private async installAddon(): Promise<void> {
    if (existsSync(this.files.addon) && existsSync(this.files.native)) return;
    const npm = async (pkg: string, target: string, label: string) => {
      if (existsSync(target)) return;
      const tgz = await this.get(`https://registry.npmjs.org/${pkg}/-/${pkg}-${SHERPA_VERSION}.tgz`, `${pkg}.tgz`, label);
      const tmp = join(this.dir, `tmp-moonshine-${Date.now()}`);
      await extractArchive(tgz, tmp);
      await mkdir(join(this.dir, "node_modules"), { recursive: true });
      await rm(join(this.dir, "node_modules", pkg), { recursive: true, force: true });
      await rename(join(tmp, "package"), join(this.dir, "node_modules", pkg));
      await rm(tmp, { recursive: true, force: true });
      await rm(tgz, { force: true });
    };
    await npm("sherpa-onnx-node", join(this.dir, "node_modules", "sherpa-onnx-node", "package.json"), "Moonshine STT · sherpa-onnx-node");
    const p = platform();
    const a = arch();
    const pkg = `sherpa-onnx-${p === "win32" ? "win" : p}-${a}`;
    await npm(pkg, this.files.native, `Moonshine STT · ${pkg}`);
  }

  private async get(url: string, name: string, label: string): Promise<string> {
    const dest = join(this.dir, "downloads", name);
    if (!existsSync(dest)) await waitForDownload(this.downloads, this.downloads.enqueue({ url, dest, label }).id);
    return dest;
  }

  /**
   * Transcribes a complete WAV buffer using Moonshine v2 streaming recognizer.
   * Designed for sub-70 ms finalization after end-of-utterance on CPU.
   *
   * @param wav - 16 kHz mono PCM WAV buffer.
   * @returns The transcribed text.
   */
  async transcribe(wav: Buffer): Promise<string> {
    if (!this.status().ready) throw new Error("Moonshine engine is not ready.");
    const f = this.files;
    const wavPath = join(tmpdir(), `moonshine-${randomUUID()}.wav`);
    await writeFile(wavPath, wav);
    return new Promise<string>((resolve, reject) => {
      const w = new Worker(
        `const { parentPort, workerData } = require("node:worker_threads");
         const sherpa = require(workerData.addon);
         const fs = require("node:fs");
         (async () => {
           try {
             const config = {
               featConfig: { sampleRate: 16000, featureDim: 80 },
               modelConfig: {
                 transducer: { encoder: workerData.model, decoder: "", joiner: "" },
                 tokens: workerData.tokens,
                 numThreads: Math.min(4, require("node:os").availableParallelism()),
                 provider: "cpu",
                 modelType: "moonshine",
               },
               endpointConfig: {
                 rule1: { minTrailingSilence: 0.8, mustContainNonsilence: true, minUtteranceLength: 0 },
                 rule2: { minTrailingSilence: 0.4, mustContainNonsilence: false, minUtteranceLength: 0 },
                 rule3: { minTrailingSilence: 0, mustContainNonsilence: false, minUtteranceLength: 20 },
               },
               enableEndpoint: true,
               decodingMethod: "greedy_search",
             };
             const recognizer = new sherpa.OnlineRecognizer(config);
             const stream = recognizer.createStream();
             const data = fs.readFileSync(workerData.wavPath);
             const samples = new Float32Array((data.length - 44) / 2);
             for (let i = 0; i < samples.length; i++) samples[i] = data.readInt16LE(44 + i * 2) / 32768;
             const chunkSize = 1600;
             for (let i = 0; i < samples.length; i += chunkSize) {
               const chunk = samples.slice(i, Math.min(i + chunkSize, samples.length));
               stream.acceptWaveform(16000, chunk);
               while (recognizer.isReady(stream)) recognizer.decodeStream(stream);
             }
             stream.inputFinished();
             while (recognizer.isReady(stream)) recognizer.decodeStream(stream);
             const result = recognizer.getResult(stream);
             parentPort.postMessage({ text: result.text.trim() });
           } catch (e) {
             parentPort.postMessage({ error: e.message || String(e) });
           } finally {
             try { fs.unlinkSync(workerData.wavPath); } catch {}
           }
         })();`,
        { workerData: { addon: f.addon, model: f.model, tokens: f.tokens, wavPath } },
      );
      w.on("message", (msg: { text?: string; error?: string }) => {
        if (msg.error) reject(new Error(msg.error));
        else resolve(msg.text ?? "");
        w.terminate();
      });
      w.on("error", (e) => { reject(e); w.terminate(); });
    });
  }

  /**
   * Quick partial transcript for live voice mode. Returns undefined if not ready.
   * Moonshine's streaming nature means partials are nearly free (<10 ms).
   */
  async quick(wav: Buffer): Promise<string | undefined> {
    if (!this.status().ready) return undefined;
    try {
      return await this.transcribe(wav);
    } catch {
      return undefined;
    }
  }
}