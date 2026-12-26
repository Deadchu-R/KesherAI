/** Golden fixtures of the mesh tools, first half, for tests/games_mesh_a.rs (K147): made-up GLBs, run through the TypeScript tools. */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadSkin } from "../../../packages/core/src/model-bones-tool.js";
import { modelCleanTool } from "../../../packages/core/src/model-clean-tool.js";
import { modelLodTool } from "../../../packages/core/src/model-lod-tool.js";
import { modelUvTool } from "../../../packages/core/src/model-uv-tool.js";
import { modelUnwrapTool } from "../../../packages/core/src/model-unwrap-tool.js";
import { meshGlb } from "../../../packages/core/src/model-fixture.js";
import { CUBE_I, CUBE_P } from "../../../packages/core/src/model-fixture.js";
import { writeGolden } from "../golden.mjs";

const ui = (f: string) => join(import.meta.dirname, "../../../plugins/model-editor/ui", f);
const load = async (f: string) => (await import(pathToFileURL(ui(f)).href)) as never;
const glb = await loadSkin(ui("skin.js"));
const tools = {
  model_clean: modelCleanTool({ load: async () => ({ clean: await load("mesh-clean.js"), glb }) }),
  model_lod: modelLodTool({ load: async () => ({ lod: await load("lod.js"), glb }) }),
  model_uv: modelUvTool({ load: async () => ({ uv: await load("uv-project.js"), glb }) }),
  model_unwrap: modelUnwrapTool({ load: async () => ({ unwrap: await load("uv-unwrap.js"), glb }) }),
};

/** A bumpy ball with a seam column, texture coordinates and normals. */
function ball(rings: number, seg: number, sy = 1.3) {
  const positions: number[] = [], index: number[] = [], uv: number[] = [], normals: number[] = [];
  for (let i = 0; i <= rings; i++) for (let j = 0; j <= seg; j++) {
    const th = (i / rings) * Math.PI, ph = ((j % seg) / seg) * Math.PI * 2, r = 1 + 0.07 * ((i * 7 + (j % seg) * 3) % 5);
    const d = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)] as const;
    const pole = i === 0 || i === rings;
    positions.push(pole ? 0 : d[0] * r, pole ? (i ? -sy : sy) : d[1] * r * sy, pole ? 0 : d[2] * r);
    normals.push(...d);
    uv.push(j / seg + 0.01 * ((i * j) % 3), i / rings);
  }
  for (let i = 0; i < rings; i++) for (let j = 0; j < seg; j++) {
    const a = i * (seg + 1) + j, c = a + seg + 1;
    index.push(a, a + 1, c, a + 1, c + 1, c);
  }
  return { positions, index, uv, normals };
}

/** A wavy grid: borders, for the reducer's heavy planes. */
function grid(n: number) {
  const positions: number[] = [], index: number[] = [], uv: number[] = [];
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
    positions.push(j / n, i / n, 0.1 * Math.sin((i * j) / 3));
    uv.push(j / n, i / n);
  }
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const a = i * (n + 1) + j, c = a + n + 1;
    index.push(a, a + 1, c + 1, a, c + 1, c);
  }
  return { positions, index, uv };
}

const meshes: Record<string, Parameters<typeof meshGlb>[0]> = {
  cube: { positions: CUBE_P, index: CUBE_I },
  open: { positions: CUBE_P, index: [...CUBE_I.slice(0, 6), ...CUBE_I.slice(12, 30)] },
  inside: { positions: CUBE_P, index: CUBE_I.map((_, i) => CUBE_I[i - (i % 3) + [0, 2, 1][i % 3]!]!).map((v, i) => (i < 9 ? CUBE_I[i]! : v)) },
  loose: { positions: [...CUBE_P, 5, 5, 5, 6, 5, 5, 5, 6, 5], index: [...CUBE_I, 8, 9, 10] },
  soup: { positions: [0, 0, 0, 2, 0, 0, 0, 2, 0, 2, 0, 0, 2, 2, 0.5, 0, 2, 0, 1, 1, 1, 1, 1, 1, 2, 2, 2] },
  ball: ball(6, 9),
  small: ball(4, 6, 0.6),
  grid: grid(7),
};

const dir = mkdtempSync(join(tmpdir(), "mesh-a-"));
const cases: unknown[] = [];
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const addFile = (name: string, bytes: Uint8Array) => {
  writeFileSync(join(dir, `${name}.glb`), bytes);
  cases.push({ fn: "file", name, glb: b64(bytes) });
};
for (const [name, m] of Object.entries(meshes)) addFile(name, await meshGlb(m));

async function run(tool: keyof typeof tools, file: string, input: Record<string, unknown>) {
  const before = new Set(readdirSync(dir));
  const args = { glb: `${file}.glb`, out: "out.glb", ...input };
  const { output } = await tools[tool].run(args, { workspace: dir } as never);
  const made = !before.has("out.glb") && readdirSync(dir).includes("out.glb");
  const out = made ? readFileSync(join(dir, "out.glb")) : undefined;
  if (made) rmSync(join(dir, "out.glb"));
  cases.push({ fn: "run", tool, input: args, said: output, ...(out ? { glb: b64(out) } : {}) });
  return out;
}

for (const file of Object.keys(meshes)) {
  for (const op of ["clean", "recalc", "flip", "fill", "loose"]) await run("model_clean", file, { op });
  await run("model_clean", file, { op: "clean", distance: 0.05 });
  await run("model_lod", file, {});
  await run("model_lod", file, { ratio: 0.4 });
  for (const mode of ["box", "planar", "cylindrical", "pack"]) await run("model_uv", file, { mode });
  await run("model_uv", file, { mode: "box", pack: true, padding: 0.02 });
  await run("model_uv", file, { mode: "planar", axis: "x", tile: 0.5 });
  await run("model_unwrap", file, { op: "unwrap" });
  await run("model_unwrap", file, { op: "unwrap", angle: 20, iterations: 12 });
  await run("model_unwrap", file, { op: "relax" });
  const marked = await run("model_unwrap", file, { op: "mark", angle: 0, seamPoints: [[[0, 0, 0], [1, 1, 1]], [[0, -2, 0], [0, 2, 0]]] });
  if (marked) {
    addFile(`${file}-marked`, marked);
    await run("model_unwrap", `${file}-marked`, { op: "unwrap", angle: 0 });
    await run("model_unwrap", `${file}-marked`, { op: "unwrap", saved: false });
  }
}
await run("model_clean", "cube", { op: "melt" });
await run("model_clean", "cube", { op: "clean", mesh: "nope" });
await run("model_lod", "cube", { ratios: [2] });
await run("model_lod", "cube", { ratios: [0.9, 0.8, 0.7, 0.6, 0.5, 0.4] });
await run("model_uv", "cube", { mode: "sphere" });
await run("model_uv", "cube", { mode: "box", axis: "w" });
await run("model_uv", "cube", { mode: "box", pack: true, tile: 1 });
rmSync(dir, { recursive: true, force: true });
writeGolden("games-mesh-a", cases);
console.log(cases.length);
