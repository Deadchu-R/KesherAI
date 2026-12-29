/**
 * Identity cases for the Rust port of pbr-flow.ts (apps/kesherd/crates/kesher-games/src/pbr_flow.rs). Writes the
 * fixture with KESHER_GOLDEN_WRITE=1 and always compares it with what the TypeScript gives now. Made-up data only.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  CORE_NODES,
  FIX_NODES,
  SEAM_LIMIT,
  TEXTURE_NEGATIVE,
  TEXTURE_WORDS,
  TILING_NODES,
  albedoGraph,
  deriveMaps,
  encodePng,
  luminance,
  materialName,
  missingNodes,
  pickCheckpoint,
  readPicture,
  samplerFor,
  seamFixGraph,
  seamScore,
  wrapBlur,
  type Picture,
} from "./pbr-flow.js";

interface GoldenApi {
  readGolden(name: string): unknown[];
  writeGolden(name: string, cases: unknown[]): void;
}

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const unhex = (s: string) => new Uint8Array(Buffer.from(s, "hex"));

/** A made-up picture; `tile` makes the right/bottom edges continue the left/top ones. */
function picture(w: number, h: number, ch: number, seed: number, tile: boolean): Picture {
  const data = new Uint8Array(w * h * ch);
  let s = seed;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < ch; c++) {
        s = (s * 1103515245 + 12345) & 0x7fffffff;
        const base = tile ? 128 + Math.round(90 * Math.sin((2 * Math.PI * (x + c)) / w) * Math.cos((2 * Math.PI * y) / h)) : (x * 255) / Math.max(1, w - 1) + (y * 7) % 31;
        data[(y * w + x) * ch + c] = Math.max(0, Math.min(255, Math.round(base + ((s >> 8) % 9))));
      }
    }
  }
  return { w, h, ch, data };
}

const pics: Array<[string, Picture]> = [
  ["grey tiling 16", picture(16, 16, 1, 3, true)],
  ["rgb wide", picture(12, 9, 3, 5, false)],
  ["rgba", picture(8, 8, 4, 7, true)],
  ["rgb tiling 20x10", picture(20, 10, 3, 11, true)],
  ["tiny", picture(3, 3, 3, 1, false)],
  ["flat", { w: 6, h: 6, ch: 3, data: new Uint8Array(6 * 6 * 3).fill(100) }],
];

const view = (p: Picture) => ({ w: p.w, h: p.h, ch: p.ch, data: hex(p.data) });

function build(): unknown[] {
  const cases: unknown[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

  add("consts", {}, {
    core: [...CORE_NODES],
    tiling: [...TILING_NODES],
    fix: [...FIX_NODES],
    words: TEXTURE_WORDS,
    negative: TEXTURE_NEGATIVE,
    limit: SEAM_LIMIT,
  });

  const lists: Array<[string[], string | undefined]> = [
    [[], undefined],
    [["sd15.safetensors", "sdxl_base.safetensors"], undefined],
    [["sd15.safetensors", "sdxl_base.safetensors"], "sd15.safetensors"],
    [["sd15.safetensors", "sdxl_base.safetensors"], "missing.safetensors"],
    [["ace_step_v1.safetensors", "stable-audio.ckpt", "wan2.1.safetensors"], undefined],
    [["music/foo.ckpt", "3d/model.ckpt", "Video\\x.ckpt", "pic.ckpt"], undefined],
    [["clip_l.safetensors", "t5xxl.safetensors", "my_lora.safetensors", "ae_vae.safetensors", "flux1-dev.safetensors"], undefined],
    [["a.ckpt", "b_FLUX.ckpt", "c_sd3.ckpt"], "b_FLUX.ckpt"],
    [["a.ckpt", "b_SD3.ckpt"], ""],
    [["Dreamshaper.safetensors"], "Dreamshaper.safetensors"],
    [["svd_xt.safetensors", "chat/x.ckpt", "speech\\y.ckpt", "embedding/z"], undefined],
    [["תמונה.safetensors", "xl-תמונה.safetensors"], undefined],
  ];
  for (const [list, active] of lists) add("pickCheckpoint", { list, active: active ?? null }, pickCheckpoint(list, active) ?? null);

  for (const c of ["flux1-dev.safetensors", "FLUX-schnell.gguf", "sdxl_turbo.safetensors", "sd15_lcm.safetensors", "sd15.safetensors", "juggernautXL_v9.safetensors", "pony_lightning.safetensors", "illustrious_hyper.safetensors", "sd3_medium.safetensors", "", "דגם.ckpt"]) {
    add("samplerFor", { ckpt: c }, samplerFor(c));
  }

  const long = "x".repeat(1100);
  const albedos = [
    { ckpt: "sd15.safetensors", prompt: "weathered red brick wall", count: 1, tiling: false, seed: 42 },
    { ckpt: "sdxl_base.safetensors", prompt: "mossy stone", count: 4, tiling: true, seed: 123456789 },
    { ckpt: "flux1-schnell.safetensors", prompt: "קיר לבנים אדום", count: 2.6, tiling: true, seed: 0 },
    { ckpt: "sd15.safetensors", prompt: long, count: 9, tiling: false, seed: 7 },
    { ckpt: "sd15.safetensors", prompt: "a😀b".repeat(400), count: 0, tiling: false, seed: 1.5 },
    { ckpt: "sd15.safetensors", prompt: "", count: -3, tiling: true, seed: 5 },
    { ckpt: "sd15.safetensors", prompt: "x", count: 2.5, tiling: false, seed: 5 },
    { ckpt: "sd15.safetensors", prompt: "x", count: Number.NaN, tiling: false, seed: 5 },
  ];
  for (const o of albedos) add("albedoGraph", { ...o, count: Number.isNaN(o.count) ? "NaN" : o.count }, albedoGraph(o));

  const fixes = [
    { image: "albedo.png", w: 512, h: 512, ckpt: "sd15.safetensors", prompt: "brick", seed: 3 },
    { image: "tile 1.png", w: 1024, h: 768, ckpt: "sdxl_base.safetensors", prompt: "גשם", seed: 99 },
    { image: "a.png", w: 100, h: 60, ckpt: "flux1-dev.safetensors", prompt: "wood", seed: 1 },
    { image: "a.png", w: 1000, h: 1000, ckpt: "sd15_turbo.safetensors", prompt: "y".repeat(1200), seed: 2 },
    { image: "odd.png", w: 33, h: 21, ckpt: "sd15.safetensors", prompt: "odd", seed: 4 },
  ];
  for (const o of fixes) add("seamFixGraph", o, seamFixGraph(o));

  const sets: Array<[string[], string[]]> = [
    [[], [...CORE_NODES]],
    [[...CORE_NODES], [...CORE_NODES]],
    [[...CORE_NODES, "SeamlessTile"], [...CORE_NODES, ...TILING_NODES]],
    [["LoadImage"], [...FIX_NODES]],
    [["KSampler"], []],
  ];
  for (const [have, need] of sets) add("missingNodes", { have, need }, missingNodes(new Set(have), need));

  for (const [name, p] of pics) {
    add("luminance", { name, ...view(p) }, Array.from(luminance(p)));
    add("seamScore", { name, ...view(p) }, seamScore(p));
  }
  add("seamScore", { name: "thin", ...view(picture(10, 3, 1, 2, false)) }, seamScore(picture(10, 3, 1, 2, false)));

  const blurSrc = Float32Array.from({ length: 35 }, (_, i) => ((i * 37) % 23) * 1.1);
  for (const [w, h, r] of [[7, 5, 0], [7, 5, 1], [7, 5, 3], [7, 5, 10], [5, 7, 2], [1, 35, 1], [35, 1, 2], [7, 5, 0.5]] as const) {
    add("wrapBlur", { src: Array.from(blurSrc), w, h, r }, Array.from(wrapBlur(blurSrc, w, h, r)));
  }

  for (const [name, p] of pics) {
    for (const strength of [undefined, 0.5, 5]) {
      const m = deriveMaps(p, strength);
      const read = (b: Uint8Array) => hex(readPicture(b)!.data);
      add("deriveMaps", { name, ...view(p), strength: strength ?? null }, { normal: read(m.normal), roughness: read(m.roughness), ao: read(m.ao), height: read(m.height) });
    }
  }

  for (const [name, p] of pics) {
    const ch = p.ch as 1 | 3 | 4;
    const png = encodePng(p.w, p.h, ch, p.data);
    const back = readPicture(png)!;
    add("encodePng", { name, ...view(p) }, { head: hex(png.subarray(0, 33)), tail: hex(png.subarray(png.length - 12)), picture: view(back) });
    add("readPicture", { png: hex(png) }, view(back));
  }
  const good = encodePng(4, 4, 1, new Uint8Array(16).fill(9));
  const bad = (b: Uint8Array) => cases.push({ fn: "readPicture", in: { png: hex(b) }, out: readPicture(b) ?? null });
  bad(new Uint8Array(0));
  bad(unhex("89504e47"));
  bad(good.subarray(0, 20));
  bad(good.subarray(0, good.length - 20));
  bad(new TextEncoder().encode("not a png at all, really not"));
  const palette = Uint8Array.from(good);
  palette[25] = 3;
  bad(palette);
  const deep = Uint8Array.from(good);
  deep[24] = 16;
  bad(deep);
  const lace = Uint8Array.from(good);
  lace[28] = 1;
  bad(lace);

  const prompts = [
    "weathered red brick wall",
    "a seamless tileable texture of the PBR material",
    "",
    "   ",
    "x y z",
    "קיר לבנים אדום ישן",
    "cobble-stone, mossy!! (wet)",
    "A  an THE of With AND Seamless Tileable TEXTURE pbr MATERIAL",
    "ÉCORCE d'arbre 2024 rough",
    "straße weiß",
    "one two three four five",
    "ΣΊΣΥΦΟΣ ΟΔΟΣ",
    "tab\tseparated\nlines",
    "מתכת brushed 金属",
    "a1 b2 c3",
  ];
  for (const p of prompts) add("materialName", { prompt: p }, materialName(p));
  return cases;
}

test("pbr-flow identity cases match the fixture", async () => {
  const url = new URL("../../../tools/identity/golden.mjs", import.meta.url).href;
  const golden = (await import(url)) as GoldenApi;
  const cases = build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") golden.writeGolden("pbr_flow", cases);
  const want = golden.readGolden("pbr_flow");
  assert.equal(want.length, cases.length);
  cases.forEach((c, i) => assert.equal(JSON.stringify(want[i]), JSON.stringify(c), `case ${i}`));
});
