/** Golden fixtures of the local providers for tests/provider_local.rs (K156): a fake server records every request. */
import { comfyFrame, comfyMessage } from "../../../packages/providers/src/comfy-progress.js";
import { ComfyUIProvider, defaultTextToImageWorkflow } from "../../../packages/providers/src/comfyui.js";
import { engineId, parseEngineUrl, probeEngine } from "../../../packages/providers/src/local-engine.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const url of [
  "", "  ", "localhost", " LocalHost:8080/ ", "127.0.0.1:8080/v1/", "http://127.1:80", "https://127.0.0.1:443/api", "0x7f.0.0.1", "2130706433", "010.0.0.1",
  "10.1.2.3:1234", "172.16.0.1", "172.32.0.1", "192.168.1.5/v1/v1", "169.254.1.1", "0.0.0.0", "8.8.8.8", "example.com", "[::1]:9", "[0:0:0:0:0:0:0:1]", "[::ffff:127.0.0.1]",
  "ftp://localhost", "http://a:b@localhost", "http://@localhost", "localhost?x=1", "localhost/?", "localhost#f", "999.1.1.1", "a.1", "localhost:99999", "localhost:abc",
  "http:\\\\localhost\\a", "localhost/a/../b/./c", "localhost/a b", "local%68ost", "lo calhost", "http:///localhost", "localhost.", "x".repeat(301),
]) add("url", { url }, [parseEngineUrl(url), engineId(url)]);

type Answer = { status: number; body: string } | null;
const run = async (fn: string, input: Record<string, unknown> & { answers: Answer[] }, call: () => Promise<unknown>) => {
  const sent: unknown[] = [];
  const left = [...input.answers];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push([init?.method ?? "GET", url, typeof init?.body === "string" ? init.body : ""]);
    const a = left.shift();
    if (!a) throw new Error("down");
    return new Response(a.body, { status: a.status });
  }) as typeof fetch;
  const result = await call().catch((e: Error) => ({ error: e.message }));
  globalThis.fetch = real;
  add(fn, input, { result, sent });
};
const ok = (body: unknown): Answer => ({ status: 200, body: typeof body === "string" ? body : JSON.stringify(body) });
for (const answers of [[ok({ data: [{ id: "a" }, { id: "" }, { id: 3 }, null, { id: "b" }] })], [ok({ data: [] })], [ok("nope")], [{ status: 401, body: "" }], [{ status: 500, body: "" }], [null]]) {
  await run("probe", { url: "localhost:8080", answers }, async () => {
    const { ms: _, ...rest } = await probeEngine("http://localhost:8080/v1", "made-up", globalThis.fetch);
    return rest;
  });
}

const comfy = () => new ComfyUIProvider({ id: "c", type: "comfyui" });
const info = (node: string, input: string, names: string[]) => ok({ [node]: { input: { required: { [input]: [names] } } } });
const files = ["sdxl.safetensors", "SD15.CKPT", "wan2.1_t2v.safetensors", "chat\\q.gguf", "image/flux.gguf", "vae-ft.safetensors", "x/vae/y.pt", "model-00001-of-00002.gguf", "a-mtp.gguf", "a-mtpx.gguf", "upscalers/u.pth", "my_clip.safetensors", "clip/c.safetensors", "MLX-model"];
await run("models", { answers: [info("CheckpointLoaderSimple", "ckpt_name", files), info("UNETLoader", "unet_name", ["video/wan2.2_t2v_5B.safetensors", "wan21_i2v.gguf", "other"])] }, () => comfy().listModels());
await run("models", { answers: [ok({}), null] }, () => comfy().listModels());

const request = { providerModelId: "m.safetensors", prompt: "a cat", width: 512, height: 768, seed: 5, steps: 20 };
add("workflow", request, defaultTextToImageWorkflow(request));

for (const [text, id] of [
  ['{"type":"progress","data":{"value":3,"max":20}}', "p"], ['{"type":"progress","data":{"value":3,"max":0}}', "p"], ['{"type":"progress","data":{"value":1,"max":2,"prompt_id":"q"}}', "p"],
  ['{"type":"execution_start"}', ""], ['{"type":"executing","data":{"node":null,"prompt_id":"p"}}', "p"], ['{"type":"executing","data":{"node":"3"}}', "p"],
  ['{"type":"execution_success","data":{}}', "p"], ['{"type":"status","data":{"status":{"exec_info":{"queue_remaining":2}}}}', ""], ['{"type":"status","data":{"status":{"exec_info":{"queue_remaining":2}}}}', "p"], ["x", ""], ['{"type":"other"}', ""],
]) add("message", { text, id }, comfyMessage(text!, id || undefined));
for (const bytes of [[0, 0, 0, 1, 0, 0, 0, 1, 1, 2, 3, 4], [0, 0, 0, 1, 0, 0, 0, 2, 255], [0, 0, 0, 2, 0, 0, 0, 1, 9], [0, 0, 0, 1, 0, 0, 0, 1]]) add("frame", { bytes }, comfyFrame(new Uint8Array(bytes).buffer));
writeGolden("provider-local", cases);
