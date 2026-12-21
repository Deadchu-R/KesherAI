import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const MAX_TEXT = 4000;
const MAX_CHUNK = 280;
const MAX_WAV = 6 * 1024 * 1024;
const MODEL = "avris/kokoro-hebrew-saspeech";

// The locally installed renderer owns the upstream model API. Keep its logs off the audio pipe.
const WORKER = String.raw`
import base64, json, os, sys

audio = sys.stdout
sys.stdout = sys.stderr
from phonikud_onnx import Phonikud
from renderer import load

diacritics = Phonikud(os.path.abspath("phonikud.int8.onnx"))
render = load(sys.argv[1], os.path.abspath("saspeech"))
for text in json.load(sys.stdin):
    wav = render(diacritics.add_diacritics(text))
    if len(wav) > 6 * 1024 * 1024:
        raise ValueError("Audio chunk too large")
    print(base64.b64encode(wav).decode("ascii"), file=audio, flush=True)
`;

/**
 * Breaks a bounded utterance into sentence-sized inputs for the local renderer.
 * @param text - The requested Hebrew utterance.
 * @returns Nonempty chunks in reading order.
 */
export function kokoroHebrewChunks(text: string): string[] {
  const chunks: string[] = [];
  const sentences = new Intl.Segmenter("he", { granularity: "sentence" });
  for (const { segment } of sentences.segment(text.slice(0, MAX_TEXT).trim())) {
    let rest = segment.trim();
    while (rest.length > MAX_CHUNK) {
      const space = rest.lastIndexOf(" ", MAX_CHUNK);
      const end = space > 0 ? space : MAX_CHUNK;
      chunks.push(rest.slice(0, end));
      rest = rest.slice(end).trimStart();
    }
    if (rest) chunks.push(rest);
  }
  return chunks;
}

/** Runs the locally provisioned SASPEECH renderer, with one active inference at a time. */
export class KokoroHebrew {
  private busy = false;
  private readonly python: string;

  /** @param dir - Local Kokoro Hebrew runtime and model directory. */
  constructor(private readonly dir: string) {
    this.python = join(dir, "venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  }

  /** Reports whether the files for the manually installed runtime are present. */
  installed(): boolean {
    return [this.python, join(this.dir, "renderer.py"), join(this.dir, "phonikud.int8.onnx"), join(this.dir, "saspeech")].every((f) => existsSync(f));
  }

  /**
   * Streams independent WAV chunks after vowelizing each segment with Phonikud ONNX.
   * @param text - Utterance to synthesize.
   * @param signal - Cancels inference when the listener leaves.
   */
  async *speak(text: string, signal: AbortSignal): AsyncGenerator<Buffer> {
    const chunks = kokoroHebrewChunks(text);
    if (!chunks.length || this.busy || !this.installed()) throw new Error("Kokoro Hebrew is unavailable");
    this.busy = true;
    let child: ReturnType<typeof spawn> | undefined;
    try {
      const cancel = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
      cancel.throwIfAborted();
      const proc = spawn(this.python, ["-u", "-c", WORKER, MODEL], {
        cwd: this.dir,
        env: { ...process.env, HF_HUB_OFFLINE: "1", PYTHONUTF8: "1" },
        signal: cancel,
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
      });
      child = proc;
      const exited = new Promise<number | null>((resolve) => {
        proc.once("error", () => resolve(null));
        proc.once("close", resolve);
      });
      proc.stdin.on("error", () => proc.kill());
      proc.stdin.end(JSON.stringify(chunks));
      let count = 0;
      const output = createInterface({ input: proc.stdout, crlfDelay: Infinity });
      for await (const line of output) {
        cancel.throwIfAborted();
        const wav = Buffer.from(line, "base64");
        if (++count > chunks.length || wav.length < 44 || wav.length > MAX_WAV ||
          wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
          throw new Error("Invalid Kokoro Hebrew audio");
        }
        yield wav;
      }
      if (await exited !== 0 || count !== chunks.length) throw new Error("Kokoro Hebrew stopped before finishing");
    } finally {
      child?.kill();
      this.busy = false;
    }
  }
}
