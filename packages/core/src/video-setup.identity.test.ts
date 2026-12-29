import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { comfyWanStatus, ensureVideoModel, RECOMMENDED_VIDEO_MODEL, setupComfyWan, videoStatus } from "./video-setup.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/**
 * The cases of crates/kesher-core/tests/video_setup.rs: what the TypeScript asks of the downloads, the engine and the
 * settings, with a fake of each and empty made-up model files. The models folder is written as MODELS.
 */

const M = RECOMMENDED_VIDEO_MODEL;
const WAN = [`video/${M.repo}/${M.file}`, "text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors", "vae/wan_2.1_vae.safetensors"];
const HUB = [
  { type: "file", path: M.file, size: 3_000_000_000 },
  { type: "file", path: "split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors", size: 10, lfs: { oid: "ab12", size: 6_700_000_000 } },
  { type: "file", path: "split_files/vae/wan_2.1_vae.safetensors", size: 250_000_000 },
];

type World = { files: string[]; jobs: Array<[number, string]>; chosen: string | null; engine: "yes" | "no" | "throws"; gb: number; finish?: boolean };
type Case = { fn: string; in: unknown; out: unknown };

async function build(): Promise<Case[]> {
  const cases: Case[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify(HUB), { status: 200 })) as unknown as typeof fetch;
  const root = mkdtempSync(join(tmpdir(), "kesher-video-setup-"));
  let n = 0;
  /** One call against one made-up world. */
  const run = async (fn: "status" | "setup" | "video" | "ensure" | "twice", w: World) => {
    const dir = join(root, String(n++));
    mkdirSync(dir, { recursive: true });
    for (const f of w.files) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), "");
    }
    const real_ = (p: string) => (p.startsWith("MODELS/") ? join(dir, p.slice("MODELS/".length)) : p);
    // Plain paths and JSON text, where Windows' backslashes are doubled.
    const shown = (s: string) => s.split(JSON.stringify(dir).slice(1, -1)).join("MODELS").split(dir).join("MODELS").replaceAll("\\\\", "/").replaceAll("\\", "/");
    const log: unknown[] = [];
    let finish: () => void = () => {};
    const downloads = {
      list: () => w.jobs.map(([i, status]) => ({ dest: join(dir, WAN[i]!), status })),
      enqueue: (job: Record<string, unknown>) => { log.push({ enqueue: JSON.parse(shown(JSON.stringify(job))) }); return { id: "job" }; },
      on: (_: string, f: (j: unknown) => void) => { finish = () => f({ id: "job", status: w.finish ? "done" : "failed" }); },
      off: () => {},
    };
    const sd = {
      ready: async (p: string) => { log.push({ ready: shown(p) }); if (w.engine === "throws") throw new Error("no engine"); return w.engine === "yes"; },
      prepare: (p: string) => { log.push({ prepare: shown(p) }); return w.gb; },
    };
    const config = { activeModels: (w.chosen === null ? {} : { video: real_(w.chosen) }) as Record<string, string> };
    const d = { sd: sd as never, downloads: downloads as never, config, modelsDir: () => dir, save: async () => { log.push({ save: shown(config.activeModels.video ?? "") }); } };
    const call = async (): Promise<unknown> => {
      try {
        const out = fn === "status" ? comfyWanStatus(dir) : fn === "setup" ? await setupComfyWan(d) : fn === "video" ? await videoStatus(d) : await ensureVideoModel(d);
        return JSON.parse(shown(JSON.stringify({ ok: out })));
      } catch (e) {
        return { error: shown((e as Error).message) };
      }
    };
    const results = [await call()];
    if (fn === "twice") {
      results.push(await call(), await (async () => ({ ok: await videoStatus(d) }))());
      finish();
      await new Promise((r) => setTimeout(r, 10));
      results.push(await (async () => JSON.parse(shown(JSON.stringify({ ok: await videoStatus(d) }))))());
    } else if (fn === "ensure") {
      finish();
      await new Promise((r) => setTimeout(r, 10));
    }
    add(fn, w, { results, log });
  };
  try {
    add("model", null, M);
    const base: World = { files: [], jobs: [], chosen: null, engine: "yes", gb: 9.25 };
    const sets = [[], [WAN[0]!], [WAN[1]!], [WAN[2]!], [WAN[0]!, WAN[1]!], WAN];
    for (const files of sets) {
      await run("status", { ...base, files });
      await run("setup", { ...base, files });
      for (const jobs of [[[0, "downloading"]], [[1, "failed"], [2, "queued"]], [[0, "done"], [1, "cancelled"]]] as Array<Array<[number, string]>>) await run("setup", { ...base, files, jobs });
      for (const chosen of [null, "", "MODELS/other.safetensors", `MODELS/${WAN[2]}`]) {
        for (const engine of ["yes", "no", "throws"] as const) {
          await run("video", { ...base, files, chosen, engine });
          if (!files.includes(WAN[0]!) && chosen !== `MODELS/${WAN[2]}`) continue;
          await run("ensure", { ...base, files, chosen, engine, gb: engine === "no" ? 0.25 : 9.25 });
        }
      }
    }
    // Nothing there: the download starts once; a failed one may be started again, a finished one is chosen.
    for (const finish of [false, true]) await run("twice", { ...base, gb: 7.5, finish });
  } finally {
    globalThis.fetch = real;
    rmSync(root, { recursive: true, force: true });
  }
  return cases;
}

test("the video setup golden cases", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("video_setup", cases);
  assert.deepEqual(readGolden("video_setup").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
