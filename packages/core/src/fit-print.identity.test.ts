import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { parseFit, parseFitPrint } from "./fit-preview.js";

test("fit_print matches the TypeScript golden cases", () => {
  const card = (id: string, name: string, layers: string, used: number, free: number) =>
    `  - ${id} (${name}): ${layers},  ${used} MiB used,  ${free} MiB free`;
  const first = card("CUDA0", "Example GPU", "60 layers", 16000, 1200);
  const overflow = card("CUDA0", "Example GPU", "49 layers (32 overflowing)", 15000, 2000);
  const fit = (name: string, log: string, stdout: string, ms: number) =>
    ({ name, op: "parseFit", log, stdout, ms, expected: parseFit(log, stdout, ms) });
  const print = (name: string, stdout: string) =>
    ({ name, op: "parseFitPrint", stdout, expected: parseFitPrint(stdout) });

  const cases = [
    fit("fits", `0.01 I print_info: n_layer = 64\r\n${first}\r\nSuccessfully fit params\n`, "-c 49152 -ngl 60\n", 1480),
    fit("tensor override without a card", "successfully fit params", "-ngl 99 -ot blk\\.(2[0-9])\\.ffn_.*_exps=CPU", 900),
    fit("fails without arguments", "failed to fit params", "", 10),
    fit("unknown architecture", "0.00.120.400 E error loading model: unknown model architecture: 'example'\n", "", 300),
    fit("overflowing layers without success log", overflow, '-c 32768 -ngl 49 -ot "blk\\.7\\.ffn_up_exps=CPU"\n', 3400),
    fit("fails without an error line", "0.01 E llama_fit_params: failed to fit CLI arguments to free memory, exiting...\n", "", 900),
    fit("last report for each card wins", [first, card("Vulkan1", " כרטיס שני ", "7 layers", 900, -2), overflow].join("\n"), "-c 32768 -ngl 49\n", 3500),
    fit("failure overrides success and arguments", "successfully fit params\nFAILED TO FIT\nerror", "--cpu-moe --ctx-size 128", 5),
    fit("empty with whitespace", "", "\uFEFF\u00a0", 0),
    fit("unrelated output and wrong numeric types", "n_layer = 0\nunrelated", "--gpu-layers nope --ctx-size Infinity -c 512", 3),
    fit("alternate numeric syntax and first alias", "", "--n-gpu-layers\u00a00x20 -ngl 5 --ctx-size 1.2e3", 0.5),
    fit("radix values round once", "", "-ngl 0x20000000000003 --ctx-size 0b1000000000000000000000000000000000000000000000000000011", 1),
    fit("Hebrew error and first matching line", "פתיחה\r\n0.01 W failed to load: דגם לדוגמה\r\nerror: later", "", 20),
    fit("error truncates at 300 UTF-16 units", `error: ${"א".repeat(290)}🙂סוף`, "", 1),
    print("host memory", "CUDA0 20000 1000 500\nHost 60000 0 900\n"),
    print("unrelated output", "nothing here"),
    print("empty", ""),
    print("wrong numeric types", "Host 1 nope 3\nHost 1 2 -3"),
    print("next-line is not JavaScript whitespace", "Host\u00851 2 3"),
    print("Hebrew and first host line", "כרטיס 1 2 3\u2028Host\u00a04 5 6\rHost 7 8 9"),
  ];

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("fit_print", cases);
  assert.deepEqual(readGolden("fit_print").map((entry: unknown) => JSON.stringify(entry)), cases.map((entry) => JSON.stringify(entry)));
});
