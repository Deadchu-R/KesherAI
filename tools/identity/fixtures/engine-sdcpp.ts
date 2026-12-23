/** Golden fixtures of packages/core/src/sdcpp.ts for kesher-core's tests/engine_sdcpp.rs (K130). Made-up names. */
import { dedupeCpuFlags, familyFor, isMlx, pickSdAssets, progressFrom } from "../../../packages/core/src/sdcpp.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const file of ["/m/wan2.1_t2v.gguf", "Wan22-turbo.gguf", "qwen_image-Q4.gguf", "Qwen Image Lightning.gguf", "flux1-schnell.gguf", "flux-dev.gguf", "sdxl-turbo.safetensors", "v1-5.ckpt", "my-mlx-model", "x/mlx/y", "amlx"]) {
  const f = familyFor(file);
  add("family", { file }, [f.id, f.modelFlag, f.companions.map((c) => [c.flag, c.path]), f.args, f.steps, f.cfg, f.video ? [f.video.frames, f.video.fps] : null, isMlx(file)]);
}
const names = ["sd-bin-Darwin-macOS-arm64.zip", "sd-bin-Linux-Ubuntu-x86_64.zip", "sd-bin-Linux-Ubuntu-x86_64-vulkan.zip", "sd-bin-win-avx2-x64.zip", "sd-bin-win-cuda12-x64.zip", "cudart-sd-bin-win-cu12-x64.zip", "sd-bin-win-vulkan-x64.zip", "sd-bin-Darwin-x86_64.zip"];
for (const platform of ["win32", "darwin", "linux", "freebsd"]) for (const arch of ["x64", "arm64"]) for (const nvidia of [true, false]) for (const list of [names, names.slice(0, 4), []]) {
  const p = pickSdAssets(list, { platform, arch, nvidia });
  add("assets", { names: list, platform, arch, nvidia }, p ? [p.engine, p.extra ?? null] : null);
}
for (const args of [["--clip-on-cpu", "-p", "x", "--clip-on-cpu", "--vae-on-cpu", "--vae-on-cpu"], ["---on-cpu", "---on-cpu", "--X-on-cpu", "--X-on-cpu"]]) add("dedupe", { args }, dedupeCpuFlags(args));
const outputs = [
  ["loading model", "using CPU backend", "text encoder ready", "sampling using Euler", "  |==>   | 3/20 - 1.50s/it", "|====| 20/20 - 2.00it/s\n", "decode_first_stage"],
  ["ggml_cuda_init: found", "get_learned_condition", "| 1/4 - 0.00it/s", "| 4/4 - 3s/it vae tiling", "generating image", "x".repeat(700) + "| 2/4 - 1s/it"],
];
for (const chunks of outputs) {
  let p = { phase: "loading" as const, startedAt: 0 } as Parameters<typeof progressFrom>[1];
  const seen: unknown[] = [];
  let text = "";
  for (const chunk of chunks) {
    text += `${chunk}\r`;
    p = progressFrom(text, p);
    seen.push([p.phase, p.step ?? null, p.steps ?? null, p.secondsPerStep ?? null, p.device ?? null]);
  }
  add("progress", { chunks }, seen);
}
writeGolden("engine-sdcpp", cases);
