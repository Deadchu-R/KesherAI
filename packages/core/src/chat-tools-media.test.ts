import { test } from "node:test";
import assert from "node:assert/strict";
import { englishPromptVia, musicKey, musicLanguage } from "./chat-tools-media.js";

test("make_music: the model's language and key words become what ACE-Step 1.5 lists", () => {
  assert.equal(musicLanguage("he"), "he");
  assert.equal(musicLanguage("Hebrew"), "he");
  assert.equal(musicLanguage("iw"), "he");
  assert.equal(musicLanguage("en-US"), "en");
  assert.equal(musicLanguage("yue"), "yue");
  assert.equal(musicLanguage("klingon"), "en");
  assert.equal(musicLanguage(undefined), "en");
  assert.equal(musicKey("a minor"), "A minor");
  assert.equal(musicKey("Am"), "A minor");
  assert.equal(musicKey("F#"), "F# major");
  assert.equal(musicKey("Bb maj"), "Bb major");
  assert.equal(musicKey("E♭ minor"), "Eb minor");
  assert.equal(musicKey("H major"), undefined);
  assert.equal(musicKey("E#"), undefined);
});

test("a song's cover: made with the active image model, no words asked for; none without a usable image model", async () => {
  const { songCover } = await import("./chat-tools-media.js");
  let asked: { prompt: string; width: number } | undefined;
  const saved: string[] = [];
  const deps = (image?: string) =>
    ({
      config: { activeModels: { image }, parts: {} },
      registry: { resolve: () => ({ providerModelId: "m", provider: { generateImage: async (r: { prompt: string; width: number }) => ((asked = r), [{ data: new Uint8Array([1]), mimeType: "image/png" }]) } }) },
      assets: { save: async (_d: Uint8Array, _m: string, extra: { meta?: { use?: string } }) => (saved.push(extra.meta?.use ?? ""), { id: "cover1" }) },
    }) as never;
  assert.equal(await songCover(deps("comfyui/sdxl.safetensors"), "happy pop, acoustic guitar", "בוקר של שבת"), "cover1");
  assert.match(asked!.prompt, /Album cover art for a happy pop, acoustic guitar song called "בוקר של שבת"\. .*No text/);
  assert.equal(asked!.width, 768);
  assert.deepEqual(saved, ["song-cover"]);
  assert.equal(await songCover(deps(undefined), "pop", undefined), undefined);
  assert.equal(await songCover(deps("comfyui/wan_2.1_vae.safetensors"), "pop", undefined), undefined, "a support file is not an image model");
});

test("pictureSize reads a PNG's and a JPEG's size from their first bytes", async () => {
  const { pictureSize } = await import("./chat-tools-media.js");
  // A PNG header: 8 signature bytes, the IHDR length and name, then width and height.
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0xe0, 0, 0, 3, 0x56]);
  assert.deepEqual(pictureSize(png), { w: 480, h: 854 });
  // A JPEG: SOI, an APP0 segment, then SOF0 with height and width.
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 1, 0xe0, 2, 0x80, 3]);
  assert.deepEqual(pictureSize(jpg), { w: 640, h: 480 });
  assert.equal(pictureSize(new Uint8Array([1, 2, 3])), undefined);
});

test("nonEnglishPrompt: a Hebrew prompt goes back for translation, English and mixed names do not", async () => {
  const { nonEnglishPrompt } = await import("./chat-tools-media.js");
  assert.equal(nonEnglishPrompt("תמונת פיקסל ארט של קוף אוכל בננה"), true);
  assert.equal(nonEnglishPrompt("pixel art of a monkey eating a banana"), false);
  assert.equal(nonEnglishPrompt("a café in Montréal, pixel art, sign that says שלום"), false);
  assert.equal(nonEnglishPrompt("1024x1024"), false);
});

test("englishPromptVia: English as it is, Hebrew through the translator, back to the chat model without one", async () => {
  const translator = { englishPrompt: async () => ({ prompt: "a monkey on a tree", translated: true }) };
  assert.deepEqual(await englishPromptVia(translator, "a red fox"), { prompt: "a red fox", translated: false });
  assert.deepEqual(await englishPromptVia(translator, "קוף על עץ"), { prompt: "a monkey on a tree", translated: true });
  assert.equal(await englishPromptVia(undefined, "קוף על עץ"), undefined);
  assert.equal(await englishPromptVia({ englishPrompt: async () => { throw new Error("no model"); } }, "קוף על עץ"), undefined);
});

test("generate_image refuses a music request (a weak model drew covers for an mp3) and still draws for a picture request", async () => {
  const { mediaTools } = await import("./chat-tools-media.js");
  const deps = { config: { activeModels: { image: "comfyui/sdxl.safetensors" }, parts: {} }, registry: { resolve: () => ({ providerModelId: "m", provider: { generateImage: async () => [{ data: new Uint8Array([1]), mimeType: "image/png" }] } }) }, assets: { save: async () => ({ id: "a1" }) }, translator: undefined } as never;
  const tool = mediaTools(deps).tools.find((t) => t.spec.name === "generate_image")!;
  const ctx = (lastUser: string) => ({ signal: new AbortController().signal, recordChange: () => undefined, lastUser }) as never;
  const refused = await tool.run({ prompt: "a colourful cover" }, ctx("ממש שיר אמפי3"));
  assert.match(refused.output, /^Not generated: the user asked for music; use make_music/);
  const drawn = await tool.run({ prompt: "a cat" }, ctx("make a song and an album cover picture"));
  assert.doesNotMatch(drawn.output, /asked for music/);
});

test("the chat's local picture, video, music and texture runners ask the guard before starting", async () => {
  const { mediaTools } = await import("./chat-tools-media.js");
  const asked: string[] = [];
  const start = () => assert.fail("a local model started on battery");
  const deps = {
    config: { activeModels: { image: "local/picture", video: "cloud/video" } },
    registry: { resolve: (id: string) => ({
      provider: id === "cloud/video" ? { location: "cloud" } : { location: "local", generateImage: start },
    }) },
    video: { ensure: start },
    flows: { state: start },
    comfyGraph: { nodes: start },
    assets: {},
    heavyRoute: {
      target: async ({ kind }: { kind: string }) => {
        asked.push(kind);
        return { target: "none", reason: "battery", heavy: true };
      },
    },
  } as never;
  const { tools } = mediaTools(deps);
  const runners = {
    generate_image: "image", generate_video: "video", animate_picture: "video", make_music: "music",
    make_sound: "music", make_3d: "3d", make_pbr_texture: "image", make_ui_sprite: "image",
  };
  const ctx = { signal: new AbortController().signal, recordChange: () => undefined, lastUser: "תכין לי את זה" };
  for (const [name, kind] of Object.entries(runners)) {
    const tool = tools.find((t) => t.spec.name === name);
    assert.ok(tool, name);
    const before = asked.length;
    const result = await tool.run({ prompt: "a cat" }, ctx);
    assert.deepEqual(asked.slice(before), [kind], name);
    assert.match(result.output, /^לא הופעל: .*סוללה.*מטען/, name);
  }
});

test("an unusable remote picture model cannot bypass the guard before local model selection", async () => {
  const { mediaTools } = await import("./chat-tools-media.js");
  const deps = {
    config: { activeModels: { image: "cloud/unavailable" } },
    registry: { resolve: () => ({ provider: { location: "cloud" } }) },
    ensureImageModel: () => assert.fail("local model selection started on battery"),
    heavyRoute: { target: async () => ({ target: "none", reason: "battery", heavy: true }) },
  } as never;
  const tool = mediaTools(deps).tools.find((t) => t.spec.name === "generate_image")!;
  const result = await tool.run({ prompt: "a cat" }, { signal: new AbortController().signal, recordChange: () => undefined });
  assert.match(result.output, /^Not run: making pictures: .*on battery.*charger/);
});

test("an optional song cover skips local generation when the image guard chooses another computer", async () => {
  const { songCover } = await import("./chat-tools-media.js");
  const deps = {
    config: { activeModels: { image: "comfyui/picture" } },
    registry: { resolve: () => ({ provider: { location: "local", generateImage: () => assert.fail("local cover started") } }) },
    heavyRoute: { target: async (job: unknown) => {
      assert.deepEqual(job, { kind: "image" });
      return { target: "peer", reason: "low-vram", heavy: true };
    } },
  } as never;
  assert.equal(await songCover(deps, "pop", undefined), undefined);
});
