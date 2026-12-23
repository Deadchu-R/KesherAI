/** Golden fixtures of hebrew-tts.ts and kokoro.ts for tests/engine_voice.rs (K131), and the worker program. Made up. */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { F5Hebrew, F5_ENGINE_GB, F5_HEBREW_REPO, F5_MODEL_GB, classifySpeechModels, parseWorkerLine, vocabBeside } from "../../../packages/core/src/hebrew-tts.js";
import { KOKORO_VOICES } from "../../../packages/core/src/kokoro.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

add("constants", {}, [F5_HEBREW_REPO, F5_ENGINE_GB, F5_MODEL_GB, KOKORO_VOICES.map((v) => [v.id, v.name])]);
const found = [
  ["C:\\m\\F5-TTS\\hebrew\\model.safetensors", "model"], ["/m/f5tts_he_v2.pt", "x"], ["/m/f5_tts/he/model.bin", "x"], ["/m/f5tts/the/model.pt", "theirs"], ["/m/f5tts-he.safetensors", "second"],
  ["/m/Zonos/model.safetensors", "z"], ["/m/wav2vec2-large/model.safetensors", "w"], ["/m/whisper-xlsr.bin", "w"], ["/m/HuBERT.pt", "h"], ["/m/f5tts/x.pt", "F5 he"], ["/m/f5tts/he", "d"],
].map(([path, name]) => ({ path: path!, name: name! }));
for (const list of [found, found.slice(1), found.slice(2, 4), []]) {
  const m = classifySpeechModels(list);
  add("classify", { found: list }, [m.f5 ? list.indexOf(m.f5) : null, m.zonos.map((f) => list.indexOf(f)), m.otherStt.map((f) => list.indexOf(f))]);
}
for (const [checkpoint, files] of [["m.pt", ["vocab.txt", "m.txt"]], ["m.pt", ["a.txt", "m.txt"]], ["m.v2.pt", ["b.TXT", "m.v2.txt"]], ["m.pt", ["only.txt", "README.txt", "license.txt", "x.json"]], ["m.pt", ["a.txt", "b.txt"]], ["m.pt", []], ["m", ["VOCAB.TXT"]]] as Array<[string, string[]]>) {
  const pick = await vocabBeside(`/d/${checkpoint}`, async () => files);
  add("vocab", { checkpoint, files }, pick ? pick.split(/[\\/]/).pop() : null);
}
for (const line of ['KESHER {"id":"a","ok":true}', 'KESHER {"id":"a","ok":1,"error":"no"}', "KESHER {}", "KESHER {bad", "LOADED cpu", 'KESHER {"ok":true,"prepared":true}', ""]) add("line", { line }, parseWorkerLine(line));

// The worker's start, its request and the program it runs, from a fake worker.
const dir = await mkdtemp(join(tmpdir(), "f5-golden-"));
await mkdir(join(dir, "venv", "bin"), { recursive: true });
await writeFile(join(dir, "venv", "bin", "python"), "");
await writeFile(join(dir, "installed-ok"), "");
const rel = (s: string) => s.split(dir).join("/e");
for (const [model, vocab, speed, ref, text] of [[undefined, undefined, 0, undefined, "  שלום  "], ["/m/he.pt", "/m/vocab.txt", 9, { wav: "/v.wav", text: "hi" }, "a\nb"], ["/m/he.pt", undefined, 0.1, undefined, "x".repeat(4010)], [undefined, "/m/vocab.txt", 1.25, undefined, "q"]] as const) {
  let started: unknown;
  let sent = "";
  const engine = new F5Hebrew(dir, {
    uv: async () => "uv",
    nvidia: async () => false,
    checkpoint: async () => ({ ...(model ? { model } : {}), ...(vocab ? { vocab } : {}) }),
    spawnWorker: (python, args, env) => {
      started = [rel(python), args.map(rel), ["UV_PYTHON_INSTALL_DIR", "UV_CACHE_DIR", "HF_HOME", "PYTHONIOENCODING", "PYTHONUTF8", "PYTHONUNBUFFERED"].map((k) => [k, rel(env[k]!)])];
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, killed: false, kill: () => true });
      child.stdin.on("data", (b: Buffer) => {
        const r = JSON.parse(String(b)) as { id: string; out: string };
        sent = rel(String(b)).split(r.id).join("ID");
        void writeFile(r.out, "wav").then(() => child.stdout.write(`KESHER ${JSON.stringify({ id: r.id, ok: true })}\n`));
      });
      return child as never;
    },
  });
  await engine.speak(text, speed, ref);
  engine.stop();
  add("speak", { model: model ?? null, vocab: vocab ?? null, speed, ref: ref ?? null, text }, [started, sent]);
}
writeFileSync(fileURLToPath(new URL("../../../apps/kesherd/crates/kesher-core/src/engines/f5_worker.py", import.meta.url)), await readFile(join(dir, "worker.py"), "utf8"));
await rm(dir, { recursive: true, force: true });
writeGolden("engine-voice", cases);
