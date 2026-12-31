import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { needsFreeCard, runSmoke, smallestSettings, smokeKind, testPicture } from "./comfy-smoke.js";
import { askEndpoint, distillAsk, llamaOnDemand, type Endpoint } from "./distill-model.js";

/** Cases of the Rust port (apps/kesherd/crates/kesher-core/src/comfy_smoke.rs): made-up data, the TypeScript's answers. */
interface Case {
  fn: string;
  in: unknown;
  out: unknown;
}

interface Scripted {
  status?: number;
  body?: string;
  error?: string;
}

const origFetch = globalThis.fetch;
const origNow = Date.now;

/** Runs `body` with `fetch` answering from a script, one entry per call, and a clock that moves `step` ms per call. */
async function withFakeFetch<T>(script: Scripted[], step: number, body: () => Promise<T>): Promise<{ value: T; calls: unknown[] }> {
  const calls: unknown[] = [];
  let at = 0;
  let t = 1_000_000;
  Date.now = () => t;
  globalThis.fetch = (async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    t += step;
    calls.push({ method: init?.method ?? "GET", url, headers: init?.headers ?? {}, body: init?.body ?? null });
    const next = script[at++];
    if (!next) throw new Error("script ended");
    if (next.error !== undefined) throw new Error(next.error);
    return new Response(next.body ?? "", { status: next.status ?? 200 });
  }) as typeof fetch;
  try {
    return { value: await body(), calls };
  } finally {
    globalThis.fetch = origFetch;
    Date.now = origNow;
  }
}

const settle = async <T>(p: Promise<T>): Promise<{ ok: T | null } | { error: string }> => {
  try {
    return { ok: (await p) ?? null };
  } catch (err) {
    return { error: (err as Error).message };
  }
};

async function makeCases(): Promise<Case[]> {
  const cases: Case[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

  for (const id of ["music-ace", "sfx-boom", "video-wan", "3d-hunyuan", "image-sdxl", "", "Music-x", "music", "sfx", "xmusic-a", "video", "3d-", "מוזיקה-1", "flux-dev", "sfx-"]) {
    const kind = smokeKind(id);
    add("smokeKind", id, kind);
    add("needsFreeCard", kind, needsFreeCard(kind));
  }

  const flows: Array<Record<string, unknown>> = [
    {},
    { a: { class_type: "KSampler", inputs: { steps: 20, seed: 7, batch_size: 4 } } },
    { a: { class_type: "KSampler", inputs: { steps: 1 } }, b: { class_type: "KSampler", inputs: { steps: "20" } }, c: { class_type: "KSampler", inputs: { steps: 3.5 } } },
    { a: { class_type: "EmptyAceStep1.5LatentAudio", inputs: { seconds: 120, batch_size: 2 } }, b: { class_type: "EmptyAceStepLatentAudio", inputs: { seconds: 30 } }, c: { class_type: "EmptyLatentAudio", inputs: { seconds: 2 } } },
    { a: { class_type: "TextEncodeAceStepAudio1.5", inputs: { duration: 60, tags: "שיר בעברית", lyrics: "" } } },
    { a: { class_type: "Wan22ImageToVideoLatent", inputs: { length: 81, width: 832, height: 480, batch_size: 3 } } },
    { a: { class_type: "Wan22ImageToVideoLatent", inputs: { length: 5, width: 128, height: "tall" } } },
    { a: { class_type: "EmptyLatentHunyuan3Dv2", inputs: { resolution: 3072, batch_size: 1 } }, b: { class_type: "VAEDecodeHunyuan3D", inputs: { octree_resolution: 256, samples: ["1", 0] } } },
    { a: { class_type: "SaveImage", inputs: { steps: 50, seconds: 99, filename_prefix: "תמונה" } } },
    { a: { class_type: "KSampler", inputs: { steps: -4 } }, b: { class_type: "KSampler", inputs: {} }, c: { class_type: "KSampler", inputs: { batch_size: 0.5 } } },
    { a: { class_type: "Unknown", inputs: { batch_size: 8 } } },
  ];
  for (const flow of flows) {
    const copy = JSON.stringify(flow);
    const out = smallestSettings(flow as never);
    assert.equal(JSON.stringify(flow), copy);
    add("smallestSettings", flow, out);
  }

  const pngCase = (size: number | undefined) => {
    const png = size === undefined ? testPicture() : testPicture(size);
    const idatLength = png.readUInt32BE(33);
    const raw = inflateSync(png.subarray(41, 41 + idatLength));
    let a = 1;
    let b = 0;
    for (const x of raw) {
      a = (a + x) % 65521;
      b = (b + a) % 65521;
    }
    add("testPicture", size ?? null, { ihdr: png.subarray(8, 33).toString("hex"), rawLen: raw.length, adler: ((b << 16) | a) >>> 0, raw: raw.length <= 8500 ? raw.toString("hex") : null, iend: png.subarray(png.length - 12).toString("hex") });
  };
  for (const size of [0, 1, 2, 5, 16, 64, undefined]) pngCase(size);

  const flow = { "3": { class_type: "KSampler", inputs: { steps: 2 } }, name: { class_type: "SaveImage", inputs: { filename_prefix: "קשר" } } };
  const history = (entry: unknown) => JSON.stringify({ abc: entry });
  const prompt = { status: 200, body: JSON.stringify({ prompt_id: "abc" }) };
  const runs: Array<{ name: string; timeoutMs?: number; pollMs?: number; step?: number; script: Scripted[] }> = [
    { name: "ok image", script: [prompt, { body: history({ status: { status_str: "success", completed: true }, outputs: { "9": { images: [{ filename: "a.png", subfolder: "" }, { filename: "b.png", subfolder: "out" }, { subfolder: "x" }, null] } } }) }] },
    { name: "ok video", step: 300, script: [prompt, { body: history({ status: { completed: true }, outputs: { "9": { images: [{ filename: "v.webp" }], animated: [true] } } }) }] },
    { name: "ok audio and 3d", step: 5000, script: [prompt, { body: history({ status: { status_str: "success" }, outputs: { a: { audio: [{ filename: "s.flac", subfolder: "audio" }] }, b: { mesh: [{ filename: "m.glb" }], text: "no" } } }) }] },
    { name: "saved nothing", script: [prompt, { body: history({ status: { status_str: "success", completed: true }, outputs: {} }) }] },
    { name: "saved nothing, no outputs", script: [prompt, { body: history({ status: { completed: true } }) }] },
    { name: "waits", step: 100, script: [prompt, { status: 404 }, { body: "not json" }, { error: "down" }, { body: "{}" }, { body: history({ status: { status_str: "running" } }) }, { body: history({ status: { completed: true }, outputs: { a: { images: [{ filename: "z.png" }] } } }) }] },
    { name: "execution error", script: [prompt, { body: history({ status: { status_str: "error", messages: [["execution_start", {}], ["execution_error", { node_type: "KSampler", exception_message: "  Out of memory\n" }]] } }) }] },
    { name: "execution error without node", script: [prompt, { body: history({ status: { status_str: "error", messages: [["execution_error", { exception_message: "x".repeat(450) }]] } }) }] },
    { name: "error without messages", script: [prompt, { body: history({ status: { status_str: "error" } }) }] },
    { name: "error without text", script: [prompt, { body: history({ status: { status_str: "error", messages: [["execution_error", {}]] } }) }] },
    { name: "refused with node errors", script: [{ status: 400, body: JSON.stringify({ node_errors: { "3": { class_type: "KSampler", errors: [{ message: "Value not in list", details: "steps: 0" }] } } }) }] },
    { name: "refused with node errors, no details or class", script: [{ status: 400, body: JSON.stringify({ node_errors: { "3": { errors: [{ message: "Missing" }] } } }) }] },
    { name: "refused with error object", script: [{ status: 400, body: JSON.stringify({ error: { message: "bad prompt" } }) }] },
    { name: "refused with error text", script: [{ status: 500, body: JSON.stringify({ error: "פשוט לא" }) }] },
    { name: "refused, nothing said", script: [{ status: 503, body: "<html>" }] },
    { name: "refused, empty node errors", script: [{ status: 400, body: JSON.stringify({ node_errors: {}, error: {} }) }] },
    { name: "refused long", script: [{ status: 400, body: JSON.stringify({ error: "y".repeat(700) }) }] },
    { name: "ok status without id", script: [{ status: 200, body: "{}" }] },
    { name: "no answer", script: [{ error: "connect ECONNREFUSED" }] },
    { name: "timeout", timeoutMs: 3000, step: 1000, script: [prompt] },
    { name: "timeout minutes", timeoutMs: 150_000, step: 60_000, script: [prompt] },
  ];
  for (const r of runs) {
    let polls = 0;
    const input = { url: "http://127.0.0.1:8188", flow, timeoutMs: r.timeoutMs ?? null, pollMs: 0, script: r.script, step: r.step ?? 0 };
    const { value, calls } = await withFakeFetch(r.script, input.step, () => runSmoke({ url: input.url, flow: flow as never, pollMs: 0, onPoll: () => polls++, ...(r.timeoutMs !== undefined ? { timeoutMs: r.timeoutMs } : {}) }));
    add("runSmoke", input, { result: value, calls, polls });
  }

  const endpoint: Endpoint = { baseUrl: "http://127.0.0.1:9001/v1", apiKey: "k-1" };
  const asks: Array<{ system: string; user: string; response: Scripted }> = [
    { system: "Shorten.", user: "long output", response: { body: JSON.stringify({ choices: [{ message: { content: "  short  " } }] }) } },
    { system: "סכם", user: "פלט ארוך", response: { body: JSON.stringify({ choices: [{ message: { content: "<think>hmm\nmore</think>\n תשובה " } }] }) } },
    { system: "s", user: "u", response: { body: JSON.stringify({ choices: [{ message: { content: "a<think>1</think>b<think>2</think>c" } }] }) } },
    { system: "s", user: "u", response: { body: JSON.stringify({ choices: [{ message: { content: "a<think>never closed" } }] }) } },
    { system: "s", user: "u", response: { body: JSON.stringify({ choices: [{ message: { content: "<think></think></think>x" } }] }) } },
    { system: "s", user: "u", response: { body: JSON.stringify({ choices: [] }) } },
    { system: "s", user: "u", response: { body: "{}" } },
    { system: "s", user: "u", response: { body: JSON.stringify({ choices: [{ message: {} }] }) } },
    { system: "s", user: "u", response: { status: 500, body: "oops" } },
    { system: "s", user: "u", response: { status: 404, body: "" } },
    { system: "s", user: "u", response: { error: "socket closed" } },
  ];
  for (const a of asks) {
    const { value, calls } = await withFakeFetch([a.response], 0, () => settle(askEndpoint(endpoint, a.system, a.user, new AbortController().signal)));
    add("askEndpoint", { endpoint, system: a.system, user: a.user, response: a.response }, { result: value, calls });
  }

  const dir = mkdtempSync(join(tmpdir(), "kesher-distill-"));
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    const beside: Endpoint = { baseUrl: "http://127.0.0.1:8080/v1", apiKey: "beside" };
    const distills: Array<{ files: Array<string | null>; beside: Endpoint | null; existing: string[]; startFails?: boolean; answers: Array<string | { error: string }> }> = [
      { files: [null], beside: null, existing: [], answers: [] },
      { files: [null, null], beside, existing: [], answers: ["from beside", { error: "beside down" }] },
      { files: ["notes.txt"], beside, existing: ["notes.txt"], answers: ["no"] },
      { files: ["missing.gguf"], beside, existing: [], answers: ["no"] },
      { files: ["a.gguf", "a.gguf"], beside: null, existing: ["a.gguf"], answers: ["one", "two"] },
      { files: ["Model.GGUF"], beside: null, existing: ["Model.GGUF"], answers: ["upper"] },
      { files: ["a.gguf", "b.gguf", null], beside, existing: ["a.gguf", "b.gguf"], answers: ["from a", "from b", "from beside"] },
      { files: ["a.gguf", "a.gguf"], beside: null, existing: ["a.gguf"], startFails: true, answers: [] },
      { files: ["a.gguf", "a.gguf"], beside: null, existing: ["a.gguf"], answers: [{ error: "ask failed" }, "after"] },
      { files: ["דגם.gguf"], beside: null, existing: ["דגם.gguf"], answers: ["עברית"] },
    ];
    for (const d of distills) {
      mkdirSync(dir, { recursive: true });
      for (const f of d.existing) writeFileSync(join(dir, f), "");
      const log: unknown[] = [];
      let n = 0;
      let asked = 0;
      const ask = (async (e: Endpoint, system: string, user: string) => {
        log.push(["ask", e.baseUrl, e.apiKey, system, user]);
        const answer = d.answers[asked++];
        if (typeof answer === "object") throw new Error(answer.error);
        return answer ?? "";
      }) as typeof askEndpoint;
      const call = distillAsk({
        file: () => d.files[n++] ?? undefined,
        beside: () => d.beside ?? undefined,
        engine: () => ({
          start: async (p: string) => {
            log.push(["start", p]);
            if (d.startFails) throw new Error("boom");
            return { baseUrl: `http://127.0.0.1:7000/${p}`, apiKey: "own" };
          },
          stop: async () => void log.push(["stop"]),
        }),
        ask,
      });
      const results: unknown[] = [];
      for (let i = 0; i < d.files.length; i++) results.push(await settle(call({ system: `sys${i}`, user: `user${i}`, signal: new AbortController().signal })));
      for (const f of d.existing) rmSync(join(dir, f), { force: true });
      add("distillAsk", d, { results, log });
    }
  } finally {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  }

  for (const version of [undefined, "b4500"]) {
    const engine = llamaOnDemand({ dir: "engines", binary: () => undefined, ...(version ? { version } : {}), args: ["--ctx-size", "4096"] });
    const stop = await settle(engine.stop());
    const start = await settle(engine.start("m.gguf"));
    add("llamaOnDemand", { binary: null, version: version ?? null }, { stop, start });
  }
  return cases;
}

test("comfy_smoke: the cases of the Rust port", async () => {
  const cases = await makeCases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("comfy_smoke", cases);
  const text = (list: unknown[]) => list.map((c) => JSON.stringify(c));
  assert.deepEqual(text(readGolden("comfy_smoke")), text(cases));
});
