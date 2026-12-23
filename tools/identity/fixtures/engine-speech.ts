/** Golden fixtures of whisper.ts, comfy-edit.ts and comfy-flows.ts for tests/engine_speech.rs (K131, K133). Made up. */
import { checkFlow, jsonFrom } from "../../../packages/core/src/comfy-edit.js";
import { withCheckpoints } from "../../../packages/core/src/comfy-flows.js";
import * as W from "../../../packages/core/src/whisper.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const names = ["whisper-bin-Win32.zip", "whisper-blas-bin-x64.zip", "whisper-bin-x64.zip", "whisper-cublas-12.4.0-bin-x64.zip", "whisper-bin-win-cuda-11.8-x64.zip"];
for (const nvidia of [true, false]) for (const list of [names, names.slice(0, 2), names.slice(3), ["x-bin-x64.zip", "cuda/x64.zip"], []]) {
  add("asset", { names: list, nvidia }, W.pickWhisperAsset(list.map((name) => ({ name })), nvidia)?.name);
}
const out = "auto-detected language: he (p = 0.9)\r\n[00:00:00.000 --> 00:00:01.500]   שלום  world \n[00:00:01.500 --> 00:00:01.600]  ,\n[00:01:02.100 --> 00:01:03,200] [BLANK_AUDIO]\n[01:02:03.000 --> 01:02:04.000] again\n(music)\nplain  line\n[00:00:05 --> 00:00:06] no fraction\n[00:00:09.000 --> 00:00:08.000] backwards";
for (const text of [out, "", "Auto-Detected Language:  engl", "auto-detected language: fr2 auto-detected language: de."]) {
  const parts = W.speechParts(text);
  add("transcript", { text }, [W.cleanTranscript(text), W.timedTranscript(text), parts, W.parseWords(text), W.attachWords(parts, W.parseWords(text)).map((p) => [p.text, (p.words ?? []).map((w) => w.text)]), W.detectedLanguage(text) ?? null]);
}
const samples = [0, 1, -1, 0.5, -0.5, 2, -2];
add("wav", { samples }, [...W.wavFrom(Float32Array.from(samples))]);

const nodes = { Load: { input: { required: { ckpt_name: [["a.safetensors", "b"]] }, optional: { n: [[1, 2]], s: ["STRING"] } } }, Out: { input: { required: { images: ["IMAGE"] } } } };
for (const flow of [
  [],
  "x",
  { "1": { class_type: "Load", inputs: { ckpt_name: "a.safetensors", n: 2, s: "q" } }, "2": { class_type: "Out", inputs: { images: ["1", 0] } } },
  { "1": { class_type: "Load", inputs: { ckpt_name: "z", n: 3 } }, "2": { class_type: "Out", inputs: { images: ["9", 0] } }, "3": { class_type: "Nope", inputs: {} }, "4": { inputs: {} }, "5": { class_type: "Out", inputs: {} } },
]) add("checkFlow", { flow, nodes }, checkFlow(flow, nodes as never));
for (const text of ['{"a":1}', 'sure <think>{"no":1}</think> here {"a":{"b":2}} ok', '```json\n{"a":1}\n``` {"b":2}', "``` [1]```", "nothing", "} {"]) {
  let parsed: unknown = null;
  try {
    parsed = jsonFrom(text);
  } catch {
    parsed = null;
  }
  add("jsonFrom", { text }, parsed);
}
const flow = { flow: { "1": { class_type: "Load", inputs: { ckpt_name: "m.safetensors" } }, "2": { class_type: "Vae", inputs: {} } }, checkpoints: { "1": "m.safetensors", "7": "m.safetensors" }, names: [{ node: "2", input: "vae_name", folder: "vae", file: "v.pt" }, { node: "1", input: "x", folder: "none", file: "v.pt" }] };
for (const available of [["sub\\m.safetensors"], ["other"], ["dir/m.safetensors", "m.safetensors"]]) {
  add("withCheckpoints", { ...flow, available }, withCheckpoints(flow as never, available, { vae: ["deep/v.pt"] }));
}
writeGolden("engine-speech", cases);
