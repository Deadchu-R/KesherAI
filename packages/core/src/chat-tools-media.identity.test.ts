import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanAppearance } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { englishPromptVia, IMAGE_SUPPORT_FILE, lookTools, mediaTools, musicKey, musicLanguage, nonEnglishPrompt } from "./chat-tools-media.js";

test("chat media tools match the Rust fixture", async () => {
  const cases: Array<{ kind: string; input: unknown; result: unknown }> = [];
  const add = (kind: string, input: unknown, result: unknown) => cases.push({ kind, input, result: result ?? null });
  for (const prompt of ["תמונת פיקסל ארט של קוף אוכל בננה", "pixel art of a monkey eating a banana",
    "a café in Montréal, pixel art, sign that says שלום", "1024x1024", "", "!!!", "abcdeffאבג", "abcdeאבגד",
    "𐐀𐐁", "العربية", "猫です"]) {
    add("nonEnglishPrompt", prompt, nonEnglishPrompt(prompt));
  }
  for (const [prompt, mode] of [
    ["a red fox", "translate"], ["קוף על עץ", "translate"], ["קוף על עץ", "missing"],
    ["קוף על עץ", "reject"], ["", "missing"], ["שלום", "unchanged"],
  ]) {
    const translator = mode === "missing" ? undefined : {
      englishPrompt: async () => {
        if (mode === "reject") throw new Error("no model");
        return { prompt: "a monkey on a tree", translated: mode !== "unchanged" };
      },
    };
    add("englishPromptVia", { prompt, mode }, await englishPromptVia(translator, prompt));
  }
  for (const file of ["comfyui/sdxl.safetensors", "comfyui/wan_2.1_vae.safetensors", "VAE/model.bin",
    "a\\CLIP_VISION\\model.bin", "upscale_models/model.bin", "abc_umT5.bin", "T5XXL", "abcVAE.pt",
    "שלוםvae.gguf", "vae.safetensors", "clip", "", 12, null, ["vae/model.bin"]]) {
    add("IMAGE_SUPPORT_FILE", file, IMAGE_SUPPORT_FILE.test(String(file)));
  }
  for (const value of ["he", "Hebrew", "iw", "en-US", "yue", "klingon", undefined, "", "עברית", "  Cantonese ",
    "ＰＴ", "p_t", "\uFEFF Spanish ", "h😀e", 12, true, {}, ["iw"], ["he", "ar"]]) {
    add("musicLanguage", value ?? null, musicLanguage(value));
  }
  for (const value of ["a minor", "Am", "F#", "Bb maj", "E♭ minor", "H major", "E#", "B#", "Fb", "Cb",
    "G♯ min", "a MAJ", "C\u0085minor", "\uFEFF D\t♭ minor\n", "", "שלום", 12, null, undefined, ["A minor"]]) {
    add("musicKey", value ?? null, musicKey(value));
  }
  const ctx = (lastUser = "") => ({ signal: new AbortController().signal, recordChange: () => undefined, lastUser }) as never;
  for (const settings of [
    { }, { image: "comfyui/sdxl.safetensors" }, { image: "bad", ensure: true },
    { image: "some-MLX", ensure: true }, { image: "comfyui/wan_2.1_vae.safetensors" },
    { image: "model", images: false, video: true, videoOn: false }, { video: true },
    { images: false, video: "waiting" }, { ensure: "waiting" }, { image: "model", reject: true },
    { image: "model", editor: true, look: true, sprite: true, video: true, translate: true },
  ]) {
    let request: unknown;
    const capture = ({ seed, ...params }: Record<string, unknown>) => {
      assert.ok(typeof seed === "number" && seed >= 0 && seed < 2 ** 31);
      request = params;
    };
    const deps = {
      config: { activeModels: { image: settings.image }, parts: { images: settings.images, video: settings.videoOn } },
      registry: { resolve: (id: string) => {
        if (id === "bad") throw new Error("unknown model");
        return { providerModelId: "m", provider: { generateImage: async (params: Record<string, unknown>) => {
          capture(params);
          if (settings.reject) throw new Error("Still downloading 1%");
          return [{ data: new Uint8Array([1]), mimeType: "image/png" }];
        } } };
      } },
      ensureImageModel: settings.ensure ? async () => settings.ensure === "waiting" ? { message: "Fetching image" } : { modelId: "replacement" } : undefined,
      video: settings.video ? {
        ensure: async () => settings.video === "waiting" ? { message: "Fetching video" } : { path: "video-model" },
        generate: async (_path: string, params: Record<string, unknown>) => {
          capture(params);
          return { data: new Uint8Array([1]), mimeType: "video/mp4" };
        },
      } : undefined,
      assets: { save: async () => ({ id: "a1" }) },
      look: settings.look ? {} : undefined,
      plugins: settings.editor ? { fileOf: (_plugin: string, path: string) => path } : undefined,
      translator: settings.translate ? { englishPrompt: async () => ({ prompt: "a monkey on a tree", translated: true }) } : undefined,
    } as never;
    const { tools, notes } = mediaTools(deps, () => settings.sprite ? { removeBackground: async () => { throw new Error("unused"); } } : {});
    const delegated = tools.filter((tool) => !["generate_image", "generate_video", "change_look"].includes(tool.spec.name))
      .map(({ risk, spec }) => ({ risk, spec }));
    add("mediaTools", { settings, delegated }, { tools: tools.map(({ risk, spec }) => ({ risk, spec })), notes });
    for (const tool of tools.filter((tool) => ["generate_image", "generate_video"].includes(tool.spec.name))) {
      for (const [params, lastUser] of [
        [{ prompt: "a colourful cover" }, "ממש שיר אמפי3"],
        [{ prompt: "a cat" }, "make a song and an album cover picture"],
        [{ prompt: "קוף על עץ" }, ""],
        [{ prompt: true, negative_prompt: "שלום", width: "0x80", height: false, seconds: "3.5" }, ""],
      ] as const) {
        request = null;
        const result = await tool.run(params, ctx(lastUser)).catch((err: Error) => ({ error: err.message }));
        add(tool.spec.name, { settings, params, lastUser }, { result, request });
      }
    }
  }
  for (const enabled of [false, true]) {
    const notes = ["existing"];
    let current: unknown = { colors: { text: "#111111" }, motion: "none" };
    const tools = lookTools({
      assets: {},
      look: enabled ? {
        get: () => current,
        set: async (next: unknown) => { current = next; },
        undo: async () => false,
      } : undefined,
    } as never, notes);
    add("lookTools", enabled, { tools: tools.map(({ risk, spec }) => ({ risk, spec })), notes });
    for (const tool of tools) {
      for (const params of [
        {}, { fontSize: true, colors: "wrong" }, { undo: true, reset: true }, { reset: true },
        { colors: { accent: "#AABBCC" }, name: "ערכת נושא", pictures: "none" },
        { colors: { bg: "#111111" }, icons: { "#/images": { emoji: "🌻" } }, fontSize: 100 },
        { preset: "paper", density: "compact" },
      ]) {
        const before = current;
        const response = await tool.run(params, ctx());
        add("change_look", { before, params, cleaned: cleanAppearance(params) }, { response, current });
      }
    }
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("chat_tools_media", cases);
  assert.deepEqual(readGolden("chat_tools_media").map((entry) => JSON.stringify(entry)), cases.map((entry) => JSON.stringify(entry)));
});
