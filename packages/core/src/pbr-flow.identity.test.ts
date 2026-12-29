/**
 * Identity cases for the Rust port of pbr-flow.ts (apps/kesherd/crates/kesher-games/src/pbr_flow.rs, card R216): the
 * fixture holds what this TypeScript makes of made-up input; the Rust test must make the same. Written with
 * `KESHER_GOLDEN_WRITE=1`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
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

/** A made-up picture: the same numbers every run. */
function picture(w: number, h: number, ch: number, kind: "noise" | "ramp" | "flat"): Picture {
  const data = new Uint8Array(w * h * ch);
  let s = 12345;
  for (let i = 0; i < data.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const px = Math.floor(i / ch);
    data[i] = kind === "noise" ? (s >> 8) & 255 : kind === "ramp" ? ((px % w) * 255) / Math.max(1, w - 1) : 90;
  }
  return { w, h, ch, data };
}

const flat = (p: Picture) => ({ w: p.w, h: p.h, ch: p.ch, data: Array.from(p.data) });
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const seen = (png: Uint8Array) => {
  const p = readPicture(png);
  return p ? flat(p) : null;
};

function cases(): unknown[] {
  const out: unknown[] = [];
  const add = (fn: string, input: unknown, result: unknown) => out.push({ fn, in: input, out: result });
  add("consts", null, { CORE_NODES, TILING_NODES, FIX_NODES, TEXTURE_WORDS, TEXTURE_NEGATIVE, SEAM_LIMIT });

  const lists: Array<[string[], string | undefined]> = [
    [["sd_xl_base_1.0.safetensors", "v1-5.safetensors"], undefined],
    [["v1-5.safetensors", "sd_xl_base_1.0.safetensors"], "v1-5.safetensors"],
    [["ace_step_v1.safetensors", "stable-audio.safetensors", "wan2.1.safetensors", "dream.ckpt"], undefined],
    [["music/a.ckpt", "3d\\b.ckpt", "chat/c.ckpt", "video/v.ckpt", "x3d/ok.ckpt", "flux1-dev.safetensors"], "flux1-dev.safetensors"],
    [["sd_xl_base_1.0.safetensors", "other.safetensors"], "ace_step.safetensors"],
    [["sd_xl_base_1.0.safetensors"], ""],
    [["LORA-thing.safetensors", "vae.safetensors", "clip_l.safetensors", "t5xxl.safetensors", "umt5.safetensors", "svd.safetensors"], undefined],
    [[], "x"],
    [["SD3_medium.safetensors", "pony.safetensors"], "none.safetensors"],
    [["ציור.safetensors", "מוסיקה.safetensors"], undefined],
  ];
  for (const [list, active] of lists) add("pickCheckpoint", active === undefined ? { list } : { list, active }, pickCheckpoint(list, active) ?? null);

  const names = ["flux1-schnell.safetensors", "FLUX1-dev.safetensors", "sd_xl_turbo_1.0.safetensors", "dreamshaper_lcm.safetensors", "sdxl_lightning_4step.safetensors", "v1-5-pruned.safetensors", "ponyDiffusion.safetensors", "sd3_medium.safetensors", "illustrious_xl.safetensors", "hyper-sd15.safetensors", "", "ציור.safetensors"];
  for (const n of names) add("samplerFor", n, samplerFor(n));

  const prompts = ["weathered red brick wall", "", "קיר לבנים אדום ישן", "x".repeat(1200), "emoji \u{1F600} tile ".repeat(10)];
  const counts = [1, 0, 2.5, 3.4, 9, -2, 4];
  let k = 0;
  for (const prompt of prompts) {
    for (const tiling of [true, false]) {
      const o = { ckpt: names[k % names.length]!, prompt, count: counts[k % counts.length]!, tiling, seed: k * 1234567 };
      add("albedoGraph", o, albedoGraph(o));
      k++;
    }
  }
  const fixes = [
    { image: "albedo.png", w: 512, h: 512, ckpt: "v1-5.safetensors", prompt: "oak planks", seed: 7 },
    { image: "ריצוף.png", w: 1024, h: 768, ckpt: "flux1-dev.safetensors", prompt: "אריחים", seed: 0 },
    { image: "a.png", w: 64, h: 40, ckpt: "sd_xl.safetensors", prompt: "", seed: 99 },
    { image: "b.png", w: 600, h: 600, ckpt: "x", prompt: "y".repeat(1100), seed: 4294967295 },
    { image: "c.png", w: 1000, h: 520, ckpt: "x", prompt: "z", seed: 1 },
  ];
  for (const o of fixes) add("seamFixGraph", o, seamFixGraph(o));

  add("missingNodes", { have: ["KSampler", "VAEDecode"], need: [...CORE_NODES] }, missingNodes(new Set(["KSampler", "VAEDecode"]), CORE_NODES));
  add("missingNodes", { have: [], need: [] }, missingNodes(new Set(), []));
  add("missingNodes", { have: [...CORE_NODES, ...TILING_NODES], need: [...TILING_NODES, ...FIX_NODES] }, missingNodes(new Set([...CORE_NODES, ...TILING_NODES]), [...TILING_NODES, ...FIX_NODES]));

  const pics: Picture[] = [
    picture(8, 8, 3, "noise"),
    picture(16, 12, 1, "ramp"),
    picture(6, 5, 4, "noise"),
    picture(3, 3, 3, "noise"),
    picture(20, 9, 3, "flat"),
    picture(33, 17, 1, "noise"),
  ];
  for (const p of pics) {
    const png = encodePng(p.w, p.h, p.ch as 1 | 3 | 4, p.data);
    add("readPicture", { png: hex(png) }, seen(png));
    add("encodePng", flat(p), seen(encodePng(p.w, p.h, p.ch as 1 | 3 | 4, p.data)));
    add("luminance", flat(p), Array.from(luminance(p)));
    add("seamScore", flat(p), seamScore(p));
    add("deriveMaps", { picture: flat(p), strength: 2 }, mapsOf(p));
  }
  add("deriveMaps", { picture: flat(pics[0]!), strength: 5.5 }, mapsOf(pics[0]!, 5.5));
  add("readPicture", { png: "" }, null);
  add("readPicture", { png: "89504e470d0a1a0a" }, null);
  add("readPicture", { png: "0102030405060708" }, null);

  for (const [w, h, r] of [[8, 8, 1], [8, 8, 0], [10, 6, 3], [5, 7, 4], [16, 16, 2]] as const) {
    const src = Float32Array.from({ length: w * h }, (_, i) => ((i * 37) % 101) + 0.25);
    add("wrapBlur", { src: Array.from(src), w, h, r }, Array.from(wrapBlur(src, w, h, r)));
  }

  for (const s of ["weathered red brick wall", "a the of", "", "  !!  ", "seamless tileable texture", "אבן ישנה מאוד מאוד", "Wood-grain, pbr material (oak) 4k", "x y zz", "ÉCORCE d'arbre ÉPAIS", "ab\ncd\tef gh", "a1 b2 c3 d4"]) add("materialName", s, materialName(s));
  return out;
}

function mapsOf(p: Picture, strength?: number) {
  const m = strength === undefined ? deriveMaps(p) : deriveMaps(p, strength);
  return { normal: seen(m.normal), roughness: seen(m.roughness), ao: seen(m.ao), height: seen(m.height) };
}

test("the Rust port gets the same results (pbr_flow)", () => {
  const made = cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("pbr_flow", made);
  const read = readGolden("pbr_flow");
  assert.equal(read.length, made.length);
  made.forEach((c, i) => assert.equal(JSON.stringify(read[i]), JSON.stringify(c)));
});
