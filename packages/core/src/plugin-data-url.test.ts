import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error plain browser module
import { dataUrlBlob } from "../../../plugins/video-editor/ui/data-url.js";
// @ts-expect-error plain browser module
import { localGltfLoader } from "../../../plugins/model-editor/ui/local-gltf.js";
// @ts-expect-error plain browser module
import { findSibling } from "../../../plugins/model-editor/ui/model-resolve.js";

const plugins = fileURLToPath(new URL("../../../plugins/", import.meta.url));
const decode = dataUrlBlob as (url: string) => Blob;

test("a data: URL is decoded in the page, without fetch", async () => {
  const png = decode("data:image/png;base64,iVBORw0KGgo=");
  assert.equal(png.type, "image/png");
  assert.deepEqual([...new Uint8Array(await png.arrayBuffer())], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(await decode("data:text/plain;charset=utf-8,%D7%A9%20a").text(), "ש a");
  assert.throws(() => decode("blob:null/1"), /data:/);
  assert.equal(await readFile(join(plugins, "video-editor/ui/data-url.js"), "utf8"), await readFile(join(plugins, "model-editor/ui/data-url.js"), "utf8"));
});

test("no plugin page calls fetch: their CSP says connect-src 'none'", async () => {
  const bad: string[] = [];
  for (const file of await readdir(plugins, { recursive: true })) {
    if (!/\.(js|mjs|html)$/.test(file) || /vendor|node_modules|dist[\\/]/.test(file)) continue;
    const code = (await readFile(join(plugins, file), "utf8")).replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
    if (/(?<![\w.])fetch\(/.test(code)) bad.push(file);
  }
  assert.deepEqual(bad, []);
});

test("the 3D editor's glTF loader reads pictures with <img> and buffers without fetch", async () => {
  type Load = (url: string, onLoad: (b: ArrayBuffer) => void, onProgress: undefined, onError: (e: Error) => void) => void;
  const parser = { options: { manager: {}, crossOrigin: "anonymous" }, textureLoader: null as unknown, fileLoader: {} as { load: Load } };
  class GLTFLoader { register(plugin: (p: typeof parser) => unknown): void { plugin(parser); } }
  class TextureLoader { crossOrigin = ""; setCrossOrigin(v: string): void { this.crossOrigin = v; } }
  localGltfLoader({ GLTFLoader, TextureLoader }, undefined, (url: string) => (url === "a.bin" ? new Blob(["hi"]) : undefined));
  assert.equal((parser.textureLoader as TextureLoader).crossOrigin, "anonymous");
  const load = (url: string) => new Promise<ArrayBuffer>((res, rej) => parser.fileLoader.load(url, res, undefined, rej));
  assert.equal((await load("data:application/octet-stream;base64,aGk=")).byteLength, 2);
  assert.equal((await load("a.bin")).byteLength, 2);
  await assert.rejects(load("b.bin"), /Missing file: b.bin/);
});

test("a file picked next to a model is found: a browser File's webkitRelativePath is an empty string", () => {
  const picked = { name: "a.bin", webkitRelativePath: "" };
  assert.equal((findSibling as (ref: string, files: unknown[]) => unknown)("a.bin", [picked]), picked);
});
