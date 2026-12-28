import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseFit, parseFitPrint } from "./fit-preview.js";

/** The golden cases the Rust port (kesher-core fit_print.rs) must answer byte for byte. Made-up data only. */
const FIXTURE = fileURLToPath(new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/fit_print.jsonl", import.meta.url));

const LOG = `0.00.512.000 I print_info: n_layer               = 64
0.01.561.041 I common_params_fit_impl:   - CUDA0 (NVIDIA GeForce RTX 3090): 60 layers,  16727 MiB used,   1237 MiB free
0.01.561.047 I common_fit_params: successfully fit params to free device memory`;
const TWO = "n_layer = 32\r\n  - CUDA0 (Card A): 10 layers,  100 MiB used,   -5 MiB free\r\n  - CUDA1 (Card B): 7 layers (3 overflowing), 200 MiB used, 50 MiB free\r\n  - CUDA0 (Card A): 12 layers, 120 MiB used, 9 MiB free\r\n";
const fits: Array<[string, string, number]> = [
  [LOG, "-c 49152 -ngl 60\n", 1480],
  ["successfully fit params", "-ngl 99 -ot blk\\.(2[0-9])\\.ffn_.*_exps=CPU", 900],
  ["failed to fit params", "", 10],
  ["0.00.120.400 E llama_model_load: error loading model: unknown model architecture: 'qwen4next'\n", "", 300],
  ["0.01 E llama_fit_params: failed to fit CLI arguments to free memory, exiting...\n", "", 900],
  [TWO, "--ctx-size 4096 --n-gpu-layers 19 -ncmoe 4", 5],
  [TWO.replace("n_layer = 32", "n_layer_kv = 5\nn_layer=7"), "-c 0x10 -ngl 1e2", 6],
  ["n_layer = 12\nsomething", "-c abc -ngl", 7],
  ["no devices", "-ngl 33", 8],
  ["12.5 W  failed to load model é\nmore", "", 9],
  ["0.1 E " + "x".repeat(400) + " error", "", 10],
  ["ERROR only", "  ", 11],
  ["- CUDA0 ( ): 1 layers, 2 MiB used, 3 MiB free\n- CUDA2 (  Spaced  ): 1 layers ( 2 overflowing), 2 MiB used, 3 MiB free", "-cmoe", 12],
];
const prints = ["CUDA0 20480 1024 512\nHost 61000 0 900\n", "nothing here", "Host 1 2\nHost 1 2 3", "x\r\nHost\t5  6   7 tail", " Host 1 2 3", "Host 1 2 3"];

const cases = [
  ...fits.map(([log, stdout, ms]) => ({ fn: "parseFit", in: { log, stdout, ms }, out: parseFit(log, stdout, ms) })),
  ...prints.map((stdout) => ({ fn: "parseFitPrint", in: { stdout }, out: parseFitPrint(stdout) })),
];
const text = cases.map((c) => `${JSON.stringify(c)}\n`).join("");

test("fit_print golden cases are what the TypeScript gives now", () => {
  // Delete the file to write it again.
  if (!existsSync(FIXTURE)) writeFileSync(FIXTURE, text);
  assert.equal(readFileSync(FIXTURE, "utf8"), text);
});
