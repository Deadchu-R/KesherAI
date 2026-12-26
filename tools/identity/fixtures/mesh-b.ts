/** Golden fixtures of the mesh tools, second half, for tests/games_mesh_b.rs (K148): made-up GLBs, run through the TypeScript. */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { applyBoneOps, loadSkin, skinGlb } from "../../../packages/core/src/model-bones-tool.js";
import { subdivideGlb } from "../../../packages/core/src/model-subdivide-tool.js";
import { solidifyGlb } from "../../../packages/core/src/model-solidify-tool.js";
import { collisionGlb } from "../../../packages/core/src/model-collision-tool.js";
import { originGlb } from "../../../packages/core/src/model-origin-tool.js";
import { CUBE_I, CUBE_P, meshGlb } from "../../../packages/core/src/model-fixture.js";
import { writeGolden } from "../golden.mjs";

const ui = (f: string) => join(import.meta.dirname, "../../../plugins/model-editor/ui", f);
const load = async (f: string) => (await import(pathToFileURL(ui(f)).href)) as never;
const skin = await loadSkin(ui("skin.js"));
const [sub, solid, col, origin] = [await load("subdivide.js"), await load("solidify.js"), await load("collision.js"), await load("origin.js")];

/** A closed bumpy ball: many corners, for the hull's cut and the capsule. */
function ball(rings: number, seg: number, sx = 1, sy = 1.7, sz = 0.8) {
  const positions: number[] = [], index: number[] = [], uv: number[] = [];
  for (let i = 0; i <= rings; i++) for (let j = 0; j < seg; j++) {
    const th = (i / rings) * Math.PI, ph = (j / seg) * Math.PI * 2, r = 1 + 0.07 * ((i * 7 + j * 3) % 5);
    positions.push(Math.sin(th) * Math.cos(ph) * r * sx + 0.3, Math.cos(th) * r * sy, Math.sin(th) * Math.sin(ph) * r * sz);
    uv.push(j / seg, i / rings);
  }
  for (let i = 0; i < rings; i++) for (let j = 0; j < seg; j++) {
    const a = i * seg + j, b = i * seg + ((j + 1) % seg), c = a + seg, d = b + seg;
    index.push(a, b, c, b, d, c);
  }
  return { positions, index, uv };
}

const sheet = { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0.2, 0, 1, 0], index: [0, 1, 2, 0, 2, 3], uv: [0, 0, 1, 0, 1, 1, 0, 1], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1] };
const meshes: Record<string, Parameters<typeof meshGlb>[0]> = {
  cube: { positions: CUBE_P, index: CUBE_I },
  sheet,
  soup: { positions: [0, 0, 0, 2, 0, 0, 0, 2, 0, 2, 0, 0, 2, 2, 0.5, 0, 2, 0] },
  flat: { positions: [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1], index: [0, 1, 2, 0, 2, 3] },
  ball: ball(5, 7),
  round: ball(6, 8, 1, 1, 1),
};
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const files: Record<string, Uint8Array> = {};
for (const [name, m] of Object.entries(meshes)) files[name] = await meshGlb(m);

const cases: unknown[] = [];
for (const [name, bytes] of Object.entries(files)) cases.push({ fn: "file", name, glb: b64(bytes) });
const add = (fn: string, file: string, args: unknown, r: { error: string } | { bytes: Uint8Array }) => {
  const { bytes, ...rest } = r as { bytes?: Uint8Array };
  cases.push({ fn, file, args, out: bytes ? { glb: b64(bytes), ...rest } : rest });
};
for (const file of Object.keys(files)) {
  for (const levels of [1, 2].filter((l) => l === 1 || !["ball", "round"].includes(file))) add("subdivide", file, { levels }, subdivideGlb(sub, skin, files[file]!, levels));
  for (const [thickness, outward] of [[0.05, false], [0.1, true]] as const) add("solidify", file, { thickness, outward }, solidifyGlb(solid, skin, files[file]!, { thickness, outward }));
  for (const [shape, engine, maxCorners] of [["auto", "generic", 0], ["box", "unreal", 0], ["sphere", "unity", 0], ["capsule", "godot", 0], ["hull", "unreal", 12], ["hull", "generic", 0]] as const) add("collision", file, { shape, engine, maxCorners }, collisionGlb(col, skin, files[file]!, { shape, engine, ...(maxCorners ? { maxCorners } : {}) }));
  for (const [mode, where] of [["center", {}], ["bottom", {}], ["top", {}], ["mass", {}], ["world", {}], ["vertex", { near: [2, 2, 2] }], ["face", { near: [1, 1, 1] }], ["point", { point: [0.25, -1, 3] }]] as const) add("origin", file, { mode, ...where }, originGlb(origin, skin, files[file]!, mode, undefined, where as never));
}
add("subdivide", "cube", { levels: 1, mesh: "nope" }, subdivideGlb(sub, skin, files.cube!, 1, "nope"));
add("solidify", "cube", { thickness: -1, outward: false }, solidifyGlb(solid, skin, files.cube!, { thickness: -1 }));

const ops = [
  { op: "add", id: "hips", head: [0, 0, 0], tail: [0, 0.5, 0], radius: 0.4 },
  { op: "child", parent: "hips" },
  { op: "add", id: "arm.L", head: [0.3, 0.5, 0], tail: [1, 0.5, 0], parent: "hips", falloff: 2 },
  { op: "mirror" },
  { op: "set", bone: "bone 2", radius: 0.2 },
  { op: "parent", bone: "hips", parent: "arm.L" },
  { op: "add", id: "hips", head: [0, 0, 0], tail: [1, 1, 1] },
  { op: "add", id: "tail", head: [0, 0], tail: [1, 1, 1] },
  { op: "parent", bone: "arm.R" },
  { op: "remove", bone: "bone 2" },
  { op: "nothing" },
  { op: "child", parent: "arm.L", id: "Right hand" },
  { op: "mirror", axis: "y", center: 2 },
];
const rig = applyBoneOps(skin, [], ops);
cases.push({ fn: "ops", ops, out: rig });
const animated = skin.cleanBones(rig.bones.map((b, i) => (i < 2 ? { ...b, anim: [{ t: 0 }, { t: 0.4, p: [0, 1, 0], r: [30, 10, -20], e: "linear" }, { t: 1, r: [0, 90, 0], e: "out" }] } : b)));
for (const [file, bones] of [["cube", rig.bones], ["ball", animated], ["sheet", animated]] as const) {
  const r = skinGlb(skin, files[file]!, bones);
  cases.push({ fn: "skin", file, bones, out: "error" in r ? r : { glb: b64(r.bytes), name: r.name, ...r.summary } });
}
writeGolden("games-mesh-b", cases);
console.log(cases.length);
