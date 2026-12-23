/** Golden fixtures of the local vision model for tests/engine_vision.rs (K135). */
import { bestNameMatch, confidenceOf, foundText, groundPrompt, parseGround, smartResize } from "../../../packages/core/src/vision-ground.js";
import { pickLocalVision, visionCoordsOf } from "../../../packages/core/src/vision-local.js";
import { pickHubFile, savedName } from "../../../packages/core/src/vision-service.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const [width, height] of [[1920, 1080], [10, 10], [1, 4000], [5000, 4000], [42, 70]]) add("resize", { width, height }, smartResize(width!, height!));
for (const coords of ["rel1000", "abs28"] as const) add("prompt", { coords, query: `  the\n blue \t Save button ${"x".repeat(320)}` }, groundPrompt({ coords }, `  the\n blue \t Save button ${"x".repeat(320)}`));
for (const text of [
  '{"point_2d": [500, 250]}', '```json\n{"bbox_2d": [100, 200, 300, 400]}\n```', '[{"point_2d":[10,20],"bbox_2d":[0,0,20,40]}]', "<think>(1,1)</think> click(start_box='(100,200)')",
  "<|box_start|>( 640 , 360 )<|box_end|>", "[1, 2, 3, 4]", "(1,2,3) then (4,5)", "(a) [7,8]", "(-5, 10)", "(1500, 10)", '{"none": true}', "It is NOT visible.", "nothing", "", "(1.2.3, 4)",
  '"point_2d": [1] "bbox_2d": [1,2]', '"POINT_2D" : [ 2.5 , 1e2 ]', "<THINK>a</THINK><think>b (9,9)", "cannot: not on the screenshot",
]) for (const coords of ["rel1000", "abs28"] as const) add("ground", { text, coords, width: 1280, height: 720 }, parseGround(text, { coords }, 1280, 720));
for (const tokens of [[], [{ token: "a", logprob: -1 }], [{ token: "12", logprob: -0.1 }, { token: "3", logprob: -0.3 }, { token: ",", logprob: -9 }], [{ token: "1", logprob: 0.5 }]]) add("confidence", { tokens }, confidenceOf(tokens));
for (const [query, names] of [
  ["the blue Save button", ["Save as…", "Save", "Cancel"]], ["save", ["Saved items", "Autosave"]], ["ok", ["okay", "OK!"]], ["the button", ["x"]], ["כפתור שמור", ["שמור בשם", "שמור"]], ["open file", ["File", "Open the file now"]],
] as const) add("match", { query, names }, bestNameMatch(query, names.map((name) => ({ name })))?.name);
for (const confidence of [undefined, 0.2, 0.875]) add("found", { confidence: confidence ?? null }, foundText({ found: true, x: 3, y: 4, ms: 1234, model: "m", ...(confidence === undefined ? {} : { confidence }) }, "computer_click"));
for (const file of ["Qwen3VL-8B.gguf", "qwen-3.5-vl.gguf", "Qwen2.5-VL-7B.gguf", "Qwen2VL.gguf", "UI-TARS-1.5.gguf", "gemma-4-12b.gguf", "a/qwen3-vl/x.gguf", "llava.gguf"]) add("coords", { file }, visionCoordsOf(file));
for (const files of [
  [], ["a/Qwen2-VL-x.gguf", "a/mmproj-short.gguf", "a/mmproj-F16-long-name.gguf", "b/gemma-4-12b.GGUF", "b\\mmproj.gguf", "c/Qwen3-VL-no.gguf", "c/plain.gguf", "d/zeta.gguf", "d/alpha.gguf", "d/mmproj-a.gguf"],
]) add("local", { files }, pickLocalVision(files));
const paths = ["x/mmproj-F32.gguf", "mmproj-f16.gguf", "deep/mmproj-F16.gguf", "Qwen3VL-8B-Instruct-Q4_K_M.gguf"];
for (const source of ["mmproj", "^mmproj-.*F16\\.gguf$", "Qwen3VL-8B-Instruct-Q4_K_M\\.gguf$", "none"]) add("hub", { paths, pattern: source }, pickHubFile(paths.map((path) => ({ path })) as never, source)?.path);
for (const [path, mmproj] of [["a/b/model.gguf", false], ["..\\..\\x y.gguf", false], ["...", false], ["p.mmproj", true], ["MMPROJ-a.GGUF", true], ["weird😀.gguf", true], [".gguf", false]] as const) add("saved", { path, mmproj }, savedName(path, mmproj));
writeGolden("engine-vision", cases);
