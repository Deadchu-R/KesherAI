import { test } from "node:test";
import assert from "node:assert/strict";
import { cancelComfyJob, jobKindOf, jobTitleOf, readComfyJobs, retryComfyJob } from "./comfy-jobs.js";

const graph = { "3": { class_type: "KSampler", inputs: { seed: 1 } }, "6": { class_type: "CLIPTextEncode", inputs: { text: "a red\nfox  in snow" } } };
const run = [1, "run-1", graph, {}, []];
const wait = [2, "wait-1", graph, {}, []];
const history = {
  "old-1": { prompt: [0, "old-1", graph, {}, []], outputs: { "9": { images: [{ filename: "a_00001_.png", subfolder: "", type: "output" }] } }, status: { status_str: "success", messages: [] } },
  "bad-1": { prompt: [0, "bad-1", graph, {}, []], outputs: {}, status: { status_str: "error", messages: [["execution_error", { exception_message: "CUDA out of memory\nat node 3" }]] } },
  "cut-1": { prompt: [0, "cut-1", graph, {}, []], outputs: {}, status: { status_str: "success", messages: [["execution_interrupted", {}]] } },
};

/** A fake ComfyUI: answers by path and remembers the posts. */
function fake() {
  const posts: Array<{ path: string; body: unknown }> = [];
  const get = (async (url: string, init?: RequestInit) => {
    const path = url.replace("http://c", "");
    if (init?.method === "POST") {
      posts.push({ path, body: JSON.parse(String(init.body)) });
      return { ok: true, json: async () => ({}) };
    }
    if (path === "/queue") return { ok: true, json: async () => ({ queue_running: [run], queue_pending: [wait] }) };
    if (path.startsWith("/history?")) return { ok: true, json: async () => history };
    if (path === "/history/bad-1") return { ok: true, json: async () => ({ "bad-1": history["bad-1"] }) };
    return { ok: false, json: async () => ({}) };
  }) as unknown as typeof fetch;
  return { get, posts };
}

test("the kind comes from the files, and a clip or sound beats a preview picture", () => {
  assert.equal(jobKindOf(["a.png"]), "image");
  assert.equal(jobKindOf(["a.png", "b.mp4"]), "video");
  assert.equal(jobKindOf(["x.flac"]), "audio");
  assert.equal(jobKindOf(["m.glb", "p.png"]), "model3d");
  assert.equal(jobKindOf([]), "other");
});

test("the title is the prompt text on one line, cut", () => {
  assert.equal(jobTitleOf(graph), "a red fox in snow");
  assert.equal(jobTitleOf({ "1": { class_type: "X", inputs: { prompt: "p".repeat(300) } } }).length, 100);
  assert.equal(jobTitleOf(undefined), "");
});

test("jobs: running, waiting, then the newest finished; failed and cancelled are told apart", async () => {
  const { get } = fake();
  const jobs = (await readComfyJobs({ url: () => "http://c", get }))!;
  assert.deepEqual(jobs.map((j) => `${j.jobId}:${j.state}`), ["run-1:running", "wait-1:waiting", "cut-1:cancelled", "bad-1:failed", "old-1:done"]);
  const bad = jobs.find((j) => j.jobId === "bad-1")!;
  assert.equal(bad.error, "CUDA out of memory at node 3");
  assert.equal(bad.canRetry, true);
  const ok = jobs.find((j) => j.jobId === "old-1")!;
  assert.deepEqual([ok.kind, ok.outputs, ok.firstFile], ["image", 1, "a_00001_.png"]);
});

test("jobs: nothing is asked while ComfyUI is down, and a dead one gives undefined", async () => {
  assert.equal(await readComfyJobs({ url: () => undefined }), undefined);
  const dead = (async () => {
    throw new Error("refused");
  }) as unknown as typeof fetch;
  assert.equal(await readComfyJobs({ url: () => "http://c", get: dead }), undefined);
});

test("cancel: a waiting job leaves the queue, the running one is interrupted, others are refused", async () => {
  const f = fake();
  const env = { url: () => "http://c", get: f.get };
  assert.equal((await cancelComfyJob(env, "wait-1")).ok, true);
  assert.equal((await cancelComfyJob(env, "run-1")).ok, true);
  assert.deepEqual(f.posts, [{ path: "/queue", body: { delete: ["wait-1"] } }, { path: "/interrupt", body: { prompt_id: "run-1" } }]);
  assert.equal((await cancelComfyJob(env, "old-1")).ok, false);
});

test("retry: queues the same graph; not while a game blocks, not while ComfyUI is down, not without a graph", async () => {
  const f = fake();
  const env = { url: () => "http://c", get: f.get };
  assert.deepEqual(await retryComfyJob(env, "bad-1"), { ok: true, text: "Queued the same job again." });
  assert.deepEqual(f.posts, [{ path: "/prompt", body: { prompt: graph } }]);
  const blocked = await retryComfyJob(env, "bad-1", () => "A game is running.");
  assert.deepEqual(blocked, { ok: false, text: "A game is running." });
  assert.equal(f.posts.length, 1);
  assert.equal((await retryComfyJob({ url: () => undefined }, "bad-1")).ok, false);
  assert.equal((await retryComfyJob(env, "nope-1")).ok, false);
});
