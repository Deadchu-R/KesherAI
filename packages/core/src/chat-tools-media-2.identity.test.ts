import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { flowTools, paintModel, pickMusicFlow, pictureSize, pictureTo3d, songCover } from "./chat-tools-media.js";

type Settings = Record<string, unknown>;

/** A PNG header, and a JPEG with one application segment before its frame header. */
const png = (w: number, h: number) => [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, w >> 8, w & 255, 0, 0, h >> 8, h & 255];
const jpeg = (w: number, h: number, marker = 0xc0) => [0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, marker, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 0, 0];
const FILES: Record<string, number[]> = { "tall.png": png(64, 128), "wide.jpg": jpeg(128, 64), "a.b.png": png(8, 8), "models/chair.GLB": [1, 2, 3], "root.glb": [4] };

/** Fake services that record what the tools asked of them. Seeds, upload numbers and times are made 0. */
function fake(settings: Settings, log: unknown[]) {
  const flows = {
    state: (id: string) => ({ allowed: settings.allowed !== false, installed: settings.installed !== false, ready: Array.isArray(settings.ready) ? settings.ready.includes(id) : settings.ready !== false, downloading: settings.downloading === true, missingGb: 7.7 }),
    setup: async (id: string) => { log.push(["setup", id]); },
    run: async (id: string, patch: (flow: unknown, upload: unknown) => unknown) => {
      log.push(["run", id]);
      const node = (n: string) => ({ inputs: new Proxy({}, { set: (_t, k, v) => { log.push(["set", n, k, k === "seed" ? 0 : v]); return true; } }) });
      const upload = async (data: Uint8Array, name: string, folder?: string) => {
        const clean = name.replace(/^kesher-\d+-/, "kesher-0-");
        log.push(["upload", data.length, clean, folder ?? null]);
        return clean;
      };
      await patch(new Proxy({}, { get: (_t, n) => node(String(n)) }), upload);
      if (settings.fail) throw new Error("ComfyUI stopped");
      return ((settings.files as string[] | undefined) ?? ["a.flac", "a.mp4", "a.glb"]).map((filename) => ({
        filename, data: new Uint8Array([9]),
        mimeType: filename.endsWith(".flac") ? "audio/flac" : filename.endsWith(".mp4") ? "video/mp4" : filename.endsWith(".bin") ? "model/gltf-binary" : "application/octet-stream",
      }));
    },
  };
  const deps = {
    flows,
    config: { activeModels: { image: settings.image }, parts: { images: settings.images, nodes: settings.nodes } },
    registry: { resolve: (id: string) => {
      if (id === "bad") throw new Error("unknown model");
      return { providerModelId: "m", provider: settings.draws === false ? {} : { generateImage: async (params: Record<string, unknown>) => {
        delete params.seed;
        log.push(["image", params]);
        return settings.draws === "nothing" ? [] : [{ data: new Uint8Array([1]), mimeType: "image/png" }];
      } } };
    } },
    translator: settings.translate ? { englishPrompt: async () => ({ prompt: "in English", translated: true }) } : undefined,
    assets: { save: async (_data: Uint8Array, mime: string, more: { sourceModelId: string; meta: unknown }) => {
      log.push(["save", mime, more.sourceModelId, more.meta]);
      return { id: `a${log.length}` };
    } },
  };
  return { flows: flows as never, deps: deps as never };
}

test("the flow tools match the Rust fixture", async () => {
  const cases: Array<{ kind: string; input: unknown; result: unknown }> = [{ kind: "files", input: FILES, result: null }];
  const add = (kind: string, input: unknown, result: unknown) => cases.push({ kind, input, result: result ?? null });
  const dir = await mkdtemp(join(tmpdir(), "kesher-media2-"));
  const workspace = join(dir, "chat");
  try {
    for (const [name, bytes] of Object.entries(FILES)) {
      await mkdir(dirname(join(workspace, name)), { recursive: true });
      await writeFile(join(workspace, name), new Uint8Array(bytes));
    }
    await writeFile(join(dir, "outside.png"), new Uint8Array(png(1, 1)));
    for (const bytes of [...Object.values(FILES), png(70000, 3), jpeg(3, 4, 0xc2), jpeg(3, 4, 0xc4), [0xff, 0xd8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0x89, 0x50, 0x4e, 0x47], [], [1, 2, 3]]) {
      add("pictureSize", bytes, pictureSize(new Uint8Array(bytes)));
    }
    for (let bits = 0; bits < 8; bits++) {
      const ready = ["music-ace-step-15-xl", "music-ace-step-15", "music-ace-step"].filter((_, i) => bits & (1 << i));
      add("pickMusicFlow", ready, pickMusicFlow((id) => ready.includes(id)));
    }
    for (const settings of [{}, { nodes: false }, { noFlows: true }]) {
      const notes: string[] = [];
      const { deps } = fake(settings, []);
      const tools = flowTools(settings.noFlows ? { config: { parts: {} } } as never : deps, notes);
      add("catalog", settings, { tools: tools.map((t) => ({ risk: t.risk, spec: t.spec })), notes });
    }
    const names = ["make_music", "make_sound", "animate_picture", "make_3d"];
    for (const settings of [{ ready: false }, { ready: false, downloading: true }, { ready: true }]) {
      for (const tool of names) {
        for (const input of [{}, { download: true }, { download: "true" }, { download: true, colours: false }]) {
          const made = flowTools(fake(settings, []).deps, []).find((t) => t.spec.name === tool)!;
          add("askFirst", { settings, tool, input }, made.askFirst!(input));
        }
      }
    }
    const words = "[Verse]\nthe rain falls softly on the quiet town tonight\n[Chorus]\nhome again";
    const runs: Array<[string, Record<string, unknown>, Settings?, string?]> = [
      ...names.flatMap((tool): Array<[string, Record<string, unknown>, Settings]> => [
        [tool, {}, { allowed: false }], [tool, {}, { installed: false }], [tool, {}, { ready: false }],
        [tool, { download: true }, { ready: false }], [tool, { download: true, colours: false }, { ready: false, downloading: true }],
      ]),
      ["make_music", { tags: "pop" }],
      ["make_music", { tags: "pop", lyrics: "[Verse] la la" }],
      ["make_music", { tags: "rain", lyrics: "" }, {}, "רק מוזיקה בבקשה"],
      ["make_music", { tags: "Instrumental piano" }],
      ["make_music", { tags: "פופ שמח", lyrics: words, language: "Hebrew", seconds: "90", bpm: "120.5", key: "a minor", title: "שיר", download: true }, { translate: true, image: "model" }],
      ["make_music", { tags: "pop", lyrics: words, seconds: 9999, bpm: 39, key: "H", title: "", cover: false }, { image: "model" }],
      ["make_music", { tags: 12, lyrics: words, seconds: -3, title: 5 }, { image: "model", draws: false }],
      ["make_music", { tags: "pop", lyrics: words }, { image: "bad" }],
      ["make_music", { tags: "pop", lyrics: words }, { image: "model", draws: "nothing" }],
      ["make_music", { tags: "pop", lyrics: words }, { image: "model", images: false }],
      ["make_music", { tags: "pop", seconds: 500 }, { ready: ["music-ace-step"] }],
      ["make_music", { tags: "pop", lyrics: words }, { ready: ["music-ace-step-15-xl"] }],
      ["make_music", { tags: "pop", lyrics: words }, { files: ["a.mp4"] }],
      ["make_music", { tags: "pop", lyrics: words }, { fail: true }],
      ["make_sound", { prompt: "rain", seconds: 2.5 }],
      ["make_sound", { prompt: "גשם", seconds: "400" }, { translate: true, files: ["a.flac", "b.flac"] }],
      ["make_sound", { seconds: 0.2 }, { files: [] }],
      ["animate_picture", { image: "[Attached: tall.png]", prompt: "pan", seconds: 2.3 }],
      ["animate_picture", { image: "wide.jpg", prompt: "זום", seconds: 40 }, { translate: true }],
      ["animate_picture", { image: "./models/../tall.png" }, { files: ["a.flac"] }],
      ["animate_picture", { image: "../outside.png", prompt: "pan" }],
      ["animate_picture", { image: "none.png" }],
      ["animate_picture", { image: "tall.png", noWorkspace: true }],
      ["make_3d", { image: "a.b.png" }],
      ["make_3d", { image: "[attached: a.b.png]", colours: false }, { files: ["x.bin"] }],
      ["make_3d", { image: "tall.png" }, { files: ["a.mp4"] }],
      ["make_3d", { image: "../outside.png" }],
      ["make_3d", {}],
      ["make_3d", { image: "tall.png", noWorkspace: true }],
    ];
    for (const [tool, input, settings = {}, lastUser = ""] of runs) {
      const log: unknown[] = [];
      const made = flowTools(fake(settings, log).deps, []).find((t) => t.spec.name === tool)!;
      const context = { signal: new AbortController().signal, lastUser, workspace: input.noWorkspace ? undefined : workspace } as never;
      let result: unknown;
      try {
        const out = await made.run(input, context) as Record<string, unknown>;
        // The time in a saved model's name is made 0, as the Rust test's clock is.
        const timeless = (s: string) => s.replace(/-[0-9a-z]+\.glb/g, "-0.glb").replaceAll("3d\\", "3d/");
        result = JSON.parse(timeless(JSON.stringify(out)));
      } catch (error) {
        result = { error: (error as Error).message };
      }
      add("run", { tool, input, settings, lastUser }, { result, log });
    }
    for (const [settings, tags, title] of [
      [{ image: "model" }, "x".repeat(400), "t".repeat(100)], [{ image: "model" }, "pop", ""], [{}, "pop", "a"],
      [{ image: "VAE/x" }, "pop", "a"],
    ] as Array<[Settings, string, string]>) {
      const log: unknown[] = [];
      const id = await songCover(fake(settings, log).deps, tags, title);
      add("songCover", { settings, tags, title }, { id: id ?? null, log });
    }
    for (const [model, look, settings = {}] of [
      ["models/chair.GLB", "oak wood ".repeat(100)], ["root.glb", "עץ", { files: ["x.bin"] }], ["root.glb", "red", { files: [] }],
      ["tall.png", "red"], ["../x.glb", "red"], ["none.glb", "red"],
    ] as Array<[string, string, Settings?]>) {
      const log: unknown[] = [];
      const made = await paintModel(fake(settings, log).flows, workspace, model, look, new AbortController().signal);
      const result = "path" in made ? { path: made.path.replace(/-[0-9a-z]+\.glb$/, "-0.glb") } : made;
      if ("path" in made) assert.deepEqual([...await readFile(join(workspace, made.path))], [9]);
      add("paintModel", { model, look, settings }, { result, log });
    }
    for (const [image, colours] of [["wide.jpg", true], ["none.png", false]] as Array<[string, boolean]>) {
      const log: unknown[] = [];
      const made = await pictureTo3d(fake({}, log).flows, workspace, image, new AbortController().signal, colours);
      const result = "path" in made ? { path: made.path.replace(/-[0-9a-z]+\.glb$/, "-0.glb") } : made;
      add("pictureTo3d", { image, colours }, { result, log });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("chat_tools_media_2", cases);
  const golden = readGolden("chat_tools_media_2");
  assert.equal(golden.length, cases.length);
  cases.forEach((c, i) => assert.equal(JSON.stringify(c), JSON.stringify(golden[i]), `case ${i}`));
});
