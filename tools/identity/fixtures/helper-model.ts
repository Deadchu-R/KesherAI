/** Golden cases for helper_model.rs (CP7.5): helper-model.ts. Made-up data only. */
import { engineIdOf, helperLimit, loadSeconds, maySwap, pickHelperModel, shortModelName, type HelperModelInput } from "../../../packages/core/src/helper-model.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const names = ["", "Qwen3-4B-Q4_K_M.gguf", "models/x/Qwen3-4B-Q4_K_M.GGUF", "D:\\m\\Coder-30B-UD-IQ3_XXS.gguf", "a.Q8_0", "a_F16.gguf", "a-BF16", "a.f32.gguf", "Q4_K_M.gguf", "-Q4.gguf", "llama.cpp", "x-Qa.gguf", "name with  spaces/and two.gguf", "a b\u00a0c.gguf", "ünï-Q5.gguf", "x-Q4-Q5.gguf", "folder/", "a.gguf.gguf", "gguf", ".gguf", "cloud/model-2.5"];
for (const n of names) {
  add("short", n, shortModelName(n));
  add("id", n, engineIdOf(n));
}
for (const s of [0, 1, 2.0833, 2.29, 2.3, 7, 17, 40.4]) add("load", s, loadSeconds(s));
for (const vram of [0, 6, 8, 8.1, 24]) for (const setting of [undefined, 0, -3, 0.4, 1, 2.5, 3, 9]) add("limit", { vram, setting: setting ?? null }, helperLimit(vram, setting));
for (const kind of ["research", "build", "lookup"] as const) add("swap", kind, maySwap(kind));

const local = [
  { path: "/m/tiny-2B-Q4.gguf", name: "tiny-2B-Q4.gguf", sizeGiB: 1.25 },
  { path: "/m/small-4B-Q4.gguf", name: "small-4B-Q4.gguf", sizeGiB: 2.75 },
  { path: "/m/small-4B-b.gguf", name: "small-4B-b.gguf", sizeGiB: 2.75 },
  { path: "/m/Coder-14B-Q4.gguf", name: "Coder-14B-Q4.gguf", sizeGiB: 9.25 },
  { path: "/m/big-20B-Q4.gguf", name: "big-20B-Q4.gguf", sizeGiB: 12.35 },
  { path: "/m/huge-70B.gguf", name: "huge-70B.gguf", sizeGiB: 40 },
  { path: "/m/embed-small.gguf", name: "embed-small.gguf", sizeGiB: 0.5 },
  { path: "/m/Whisper-x.gguf", name: "Whisper-x.gguf", sizeGiB: 0.25 },
  { path: "/m/lead-8B-Q4.gguf", name: "lead-8B-Q4.gguf", sizeGiB: 5 },
];
const leads = [
  { modelId: "llamacpp/lead-8B-Q4", path: "/m/lead-8B-Q4.gguf", sizeGiB: 5 },
  { modelId: "llamacpp/small-4B-Q4", path: "/m/small-4B-Q4.gguf", sizeGiB: 2.75 },
  { modelId: "cloud-model-a" },
  { modelId: "" },
  { modelId: "llamacpp/x", path: "" },
];
for (const kind of ["research", "build", "lookup"] as const) {
  for (const choice of ["auto", "  ", "inherit", "small", "strong", " strong ", "llamacpp/big-20B-Q4", "/m/Coder-14B-Q4.gguf", "llamacpp/huge-70B", "llamacpp/lead-8B-Q4", "cloud-model-a", "cloud-model-b", "ollama/thing-Q4"]) {
    for (const vramGiB of [0, 6, 12, 16, 24, 80]) {
      for (const lead of leads) {
        const input: HelperModelInput = { kind, choice, vramGiB, lead, local, cloud: ["cloud-model-a"] };
        const out = pickHelperModel(input);
        add("pick", { kind, choice, vramGiB, lead: leads.indexOf(lead), files: true }, out);
      }
    }
  }
  add("pick", { kind, choice: "auto", vramGiB: 24, lead: 0, files: false }, pickHelperModel({ kind, choice: "auto", vramGiB: 24, lead: leads[0]!, local: [], cloud: [] }));
}
add("models", null, { local, leads });
writeGolden("helper-model", cases);
