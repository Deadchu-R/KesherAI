/** Golden fixtures of side-engine.ts, quick-engines.ts and runtimes.ts for tests/engine_side.rs (K132). Made up. */
import { quickArgs, quickModelId } from "../../../packages/core/src/quick-engines.js";
import { nodeDownload, uvAsset } from "../../../packages/core/src/runtimes.js";
import { SideEngine, smallerBeside } from "../../../packages/core/src/side-engine.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const path of ["/m/Qwen 3  4B.GGUF", "/m/a.gguf", "/m/b.bin", "/m/x .gguf", "gguf", "/m/שלום עולם.gguf"]) {
  add("sideId", { path }, SideEngine.idOf(path));
  for (const device of ["gpu", "cpu"] as const) add("quickId", { device, path }, quickModelId(device, path));
}
for (const device of ["gpu", "cpu"] as const) for (const parallel of [1, 4]) for (const threads of [0, 8]) add("quickArgs", { device, parallel, threads }, quickArgs(device, parallel, threads));
const sizes: Record<string, number> = { s: 6, b: 10, m: 7, z: 0 };
for (const [path, main, running] of [["s", "b", true], ["m", "b", true], ["s", "b", false], ["z", "b", true], ["s", "none", true], ["s", undefined, true]] as const) {
  add("smallerBeside", { path, main, running }, smallerBeside({ running, modelPath: path, modelId: "id" }, main, (p) => sizes[p]));
}
const index = [{ version: "v25.0.0", lts: false as const, files: ["linux-x64", "win-x64-zip", "osx-arm64-tar", "linux-arm64"] }, { version: "v24.1.0", lts: "Krypton", files: ["linux-x64", "win-x64-zip", "osx-arm64-tar"] }];
for (const platform of ["linux", "win32", "darwin"] as const) for (const arch of ["x64", "arm64"]) {
  const d = nodeDownload(index, platform, arch);
  add("nodeDownload", { platform, arch, index: index.map((r) => ({ version: r.version, lts: !!r.lts, files: r.files })) }, d ? [d.url, d.file, d.version] : null);
  const names = ["x86_64", "aarch64"].flatMap((c) => [`uv-${c}-pc-windows-msvc.zip`, `uv-${c}-apple-darwin.tar.gz`, `uv-${c}-unknown-linux-gnu.tar.gz`]);
  add("uvAsset", { platform, arch }, uvAsset(names.map((name) => ({ name })), platform, arch)?.name);
}
writeGolden("engine-side", cases);
