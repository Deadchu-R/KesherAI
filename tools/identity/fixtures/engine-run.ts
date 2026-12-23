/** Golden fixtures of running the image and speech programs, with fake programs (shell scripts, so this runs on Linux
 * or macOS), for tests/engine_run.rs (K130, K131). */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SdEngine } from "../../../packages/core/src/sdcpp.js";
import { WhisperEngine } from "../../../packages/core/src/whisper.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const root = mkdtempSync(join(tmpdir(), "engines-"));
const program = (name: string, body: string) => {
  const file = join(root, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
};

// The image program: it logs its arguments and the gentle switches, then does what the script says.
const OUT = 'prev=""; for a in "$@"; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; done';
const LOG = `echo "$GGML_VK_DISABLE_COOPMAT|$*" >> "${root}/calls"`;
const scripts: Record<string, string> = {
  ok: `${LOG}; ${OUT}; echo "using CUDA backend" >&2; echo "sampling" >&2; echo "|==| 2/4 - 1.5s/it" >&2; printf PNG > "$out"`,
  fails: `${LOG}; i=0; while [ $i -lt 15 ]; do echo "line $i" >&2; i=$((i+1)); done; exit 3`,
  empty: `${LOG}; echo "nothing made" >&2`,
  lost: `${LOG}; ${OUT}; if [ "$GGML_VK_DISABLE_COOPMAT" = 1 ]; then printf PNG > "$out"; else echo "vk::Queue::submit: ErrorDeviceLost" >&2; exit 1; fi`,
  "lost-twice": `${LOG}; echo "DeviceLost" >&2; exit 1`,
};
const { readFileSync } = await import("node:fs");
for (const [name, body] of Object.entries(scripts)) {
  const exe = program(`sd-${name}`, body);
  rmSync(join(root, "calls"), { force: true });
  const engine = new SdEngine(root, () => root, {} as never);
  Object.assign(engine, { install: async () => exe, ready: async () => true, memoryArgs: async () => ["--offload-to-cpu", "--clip-on-cpu"] });
  let said: string;
  try {
    const made = await engine.generate("/models/model.safetensors", { prompt: "a cat", width: 512, height: 512, seed: 7, steps: 4 } as never);
    said = Buffer.from(made.data).toString();
  } catch (e) {
    said = (e as Error).message;
  }
  const calls = readFileSync(join(root, "calls"), "utf8").trim().split("\n").map((l) => l.replace(/-o \S+/, "-o OUT"));
  cases.push({ fn: "image", name, script: body.replaceAll(root, "ROOT"), said, calls });
}

// The speech program: with -dl it names the language in the recording's text, else it prints the model and the flags.
const speech = program(
  "whisper-cli",
  `case "$*" in *-dl*) echo "$2" | sed 's#.*/##' >> "${root}/calls"; echo "auto-detected language: $(cat "$4") (p = 0.9)" >&2;; *) [ "$(cat "$4")" = bad ] && { printf 'a\\nb\\nc\\nd\\n' >&2; exit 2; }; echo "$2" | sed 's#.*/##' >> "${root}/calls"; shift 4; echo "$*";; esac`,
);
const models = join(root, "speech-to-text", "ggml-org");
mkdirSync(models, { recursive: true });
const HE = "ivrit-ai-large-v3-turbo.bin";
const SMALL = "ggml-small-q5_1.bin";
type Ask = [string, string, string, boolean];
const sessions: Array<[string[], Ask[]]> = [
  [[HE, SMALL], [...Array.from({ length: 8 }, (): Ask => ["he", "auto", ".wav", false]), ["en", "auto", ".MP3", true], ["en", "he", ".exe", false], ["bad", "en", ".wav", false], ["x", "EN", ".ogg", false]]],
  [[SMALL], [["he", "auto", ".wav", false], ["he", "he", ".wav", false]]],
  [[HE], [["he", "auto", ".wav", false]]],
  [[], [["he", "auto", ".wav", false]]],
];
for (const [present, asks] of sessions) {
  rmSync(models, { recursive: true, force: true });
  mkdirSync(models, { recursive: true });
  for (const m of present) writeFileSync(join(models, m), "m");
  const engine = new WhisperEngine(root, () => root, {} as never);
  Object.assign(engine, { binary: async () => speech, status: async () => ({ engine: true, model: present[0] ? join(models, present[0]) : undefined }) });
  const steps = [];
  for (const [audio, language, ext, timestamps] of asks) {
    rmSync(join(root, "calls"), { force: true });
    let said: string;
    try {
      said = await (engine as unknown as { raw(w: Buffer, l: string, e: string, t: boolean): Promise<string> }).raw(Buffer.from(audio), language, ext, timestamps);
    } catch (e) {
      said = (e as Error).message;
    }
    let calls: string[] = [];
    try {
      calls = readFileSync(join(root, "calls"), "utf8").trim().split("\n");
    } catch {
      /* the program did not run */
    }
    // The threads depend on the computer.
    steps.push({ audio, language, ext, timestamps, said: said.replace(/-t \d+/, "-t N"), calls });
  }
  cases.push({ fn: "speech", models: present, script: "", steps });
}
rmSync(root, { recursive: true, force: true });
writeGolden("engine-run", cases);
console.log(cases.length);
process.exit(0);
