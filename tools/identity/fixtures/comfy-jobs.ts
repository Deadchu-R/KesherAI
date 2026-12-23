/** Golden fixtures of the ComfyUI jobs for tests/engine_comfy_jobs.rs (K134): a fake ComfyUI records every call. */
import { cancelComfyJob, jobKindOf, jobTitleOf, readComfyJobs, retryComfyJob } from "../../../packages/core/src/comfy-jobs.js";
import { torchIndex } from "../../../packages/core/src/comfy-manager.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const files of [[], ["a.PNG"], ["a.webp"], ["a.gif", "b.jpeg"], ["p.png", "c.mp4"], ["s.flac", "c.gif"], ["m.glb", "c.mp4"], ["x.txt", "noext", "png"]]) add("kind", { files }, jobKindOf(files));
for (const graph of [
  null,
  {},
  { "10": { class_type: "Any", inputs: { text: "second" } }, "2": { class_type: "Any", inputs: { prompt: "first\n\t one " } } },
  { "1": { class_type: "Any", inputs: { text: "plain" } }, "2": { class_type: "CLIPTextEncode", inputs: { text: "  " } }, "3": { class_type: "textencodeX", inputs: { tags: "tags, here" } } },
  { a: { class_type: "Prompt", inputs: { positive_prompt: "x".repeat(130) } } },
]) add("title", { graph }, jobTitleOf(graph));

const graph = { "10": { class_type: "CLIPTextEncode", inputs: { text: "a cat", n: 1.5 } }, "2": { class_type: "KSampler", inputs: { seed: 7 } } };
const queue = { queue_running: [[1, "run-1", graph]], queue_pending: [[2, "wait-1", graph], [3, "bad id", graph], [4, 5], "x"] };
const entry = (outputs: unknown, messages: unknown[] = [], status_str = "success") => ({ prompt: [1, "x", graph], outputs, status: { status_str, messages } });
const history = {
  "old-1": entry({ "9": { images: [{ filename: "a.png" }, { filename: "" }, {}] }, "3": { gifs: [{ filename: "b.mp4" }], note: "n" } }),
  "run-1": entry({}),
  "failed-1": entry({}, [["execution_error", { exception_message: " out of\n memory " + "y".repeat(200) }]], "error"),
  "stopped-1": entry({}, [["execution_interrupted", {}]], "error"),
  "bare-1": {},
};
type Answer = { status: number; body?: unknown } | null;
const base = "http://127.0.0.1:8188";
const run = async (fn: string, input: { answers: Answer[]; id?: string; blocked?: string; down?: boolean }, call: (env: { url: () => string | undefined; get: typeof fetch }) => Promise<unknown>) => {
  const sent: unknown[] = [];
  const left = [...input.answers];
  const get = (async (url: string, init?: RequestInit) => {
    sent.push([init?.method ?? "GET", url, init?.body ?? ""]);
    const a = left.shift();
    if (!a) throw new Error("down");
    return new Response(a.body === undefined ? "nope" : JSON.stringify(a.body), { status: a.status });
  }) as typeof fetch;
  const result = await call({ url: () => (input.down ? undefined : base), get });
  add(fn, input, { result: result ?? null, sent });
};
const ok = (body: unknown = {}): Answer => ({ status: 200, body });
for (const input of [{ answers: [ok(queue), ok(history)] }, { answers: [null, ok(history)] }, { answers: [ok(queue), { status: 500, body: {} }] }, { answers: [null, { status: 200 }] }, { answers: [], down: true }]) await run("read", input, (env) => readComfyJobs(env));
for (const input of [
  { id: "wait-1", answers: [ok(queue), ok()] },
  { id: "wait-1", answers: [ok(queue), null] },
  { id: "run-1", answers: [ok(queue), ok()] },
  { id: "run-1", answers: [ok(queue), { status: 400, body: {} }] },
  { id: "gone", answers: [ok(queue)] },
  { id: "gone", answers: [], down: true },
]) await run("cancel", input, (env) => cancelComfyJob(env, input.id));
for (const input of [
  { id: "old-1", answers: [ok(history), ok()] },
  { id: "old-1", answers: [ok(history), { status: 400, body: {} }] },
  { id: "bare-1", answers: [ok(history)] },
  { id: "a b/c", answers: [null] },
  { id: "old-1", answers: [], blocked: "A game is running." },
  { id: "old-1", answers: [], down: true },
]) await run("retry", input, (env) => retryComfyJob(env, input.id, () => input.blocked));

// The other platforms' answers are checked by hand in the Rust test.
if (process.platform === "linux") for (const [nvidia, amd] of [[true, false], [false, true], [false, false]] as const) add("torch", { nvidia, amd }, torchIndex(nvidia, amd));
writeGolden("engine-comfy-jobs", cases);
