import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { DECISION_MODELS } from "@kesher/shared";
import type { DownloadManager } from "@kesher/downloads";
import type { KesherServices } from "./services.js";
import { DecisionService, topTokens } from "./decision-service.js";
import { decideRoutes } from "./routes/decide.js";

const nemo = DECISION_MODELS[0]!;

/** A download manager that writes the file at once and says it is done. */
function fakeDownloads(): { dm: DownloadManager; jobs: string[] } {
  const em = new EventEmitter();
  const jobs: string[] = [];
  const dm = Object.assign(em, {
    enqueue: (o: { dest: string }) => {
      jobs.push(o.dest);
      const id = `j${jobs.length}`;
      void writeFile(o.dest, "gguf").then(() => setImmediate(() => em.emit("update", { id, status: "done" })));
      return { id };
    },
  }) as unknown as DownloadManager;
  return { dm, jobs };
}

/** A decision model that always prefers the second option (B), as llama-server's newer logprobs shape. */
const fakeModel = (calls: unknown[]): typeof fetch =>
  (async (_url: string, init: { body: string }) => {
    calls.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ choices: [{ text: " B", logprobs: { content: [{ token: " B", logprob: -0.1, top_logprobs: [{ token: " B", logprob: -0.1 }, { token: " A", logprob: -2.5 }, { token: " C", logprob: -4 }, { token: "The", logprob: -5 }] }] } }] }));
  }) as unknown as typeof fetch;

async function setup(t: { after(fn: () => Promise<void>): void }, blocked: "game" | "hours" | undefined = undefined) {
  const root = await mkdtemp(join(tmpdir(), "kesher-decide-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { dm, jobs } = fakeDownloads();
  const loads: string[] = [];
  const stops: string[] = [];
  const calls: unknown[] = [];
  const state = { blocked };
  const svc = new DecisionService({
    paths: { models: root, engines: root },
    config: { engines: {} },
    downloads: dm,
    binary: () => undefined,
    blocked: async () => state.blocked,
    makeEngine: (port) => ({ baseUrl: `http://127.0.0.1:${port}`, apiKey: "k", load: async (p) => void loads.push(p), stop: async (why) => void stops.push(why ?? "") }),
    listFiles: async (repo) => (repo === nemo.ggufRepos[1] ? [{ path: "nvidia_NVIDIA-Nemotron-3.5-Decision-8B-Q8_0.gguf", size: 9e9, url: "https://example.invalid/q8" }, { path: "nvidia_NVIDIA-Nemotron-3.5-Decision-8B-Q4_K_M.gguf", size: 5.2e9, url: "https://example.invalid/q4" }] : []),
    fetch: fakeModel(calls),
  });
  return { svc, jobs, loads, stops, calls, state };
}

test("the catalog holds Nemotron 3.5 Decision 8B as an optional model with its license and an Install button", () => {
  assert.equal(nemo.id, "nemotron-3.5-decision-8b");
  assert.equal(nemo.optional, true);
  assert.equal(nemo.license, "OpenMDW-1.1");
  assert.equal(nemo.installId, "decision-model");
  assert.match("nvidia_NVIDIA-Nemotron-3.5-Decision-8B-Q4_K_M.gguf", new RegExp(nemo.filePattern, "i"));
});

test("DecisionService: nothing installed or loaded until asked, downloads on demand, loads at the first decide, unloads", async (t) => {
  const { svc, jobs, loads, stops, calls } = await setup(t);
  assert.deepEqual(await svc.installed(), []);
  assert.deepEqual(loads, [], "making the service loads nothing");
  await assert.rejects(svc.decide({ prompt: "Which?", options: ["a", "b"] }), (e: Error & { reason?: string }) => e.reason === "not-installed");
  await svc.install(nemo);
  assert.equal(jobs.length, 1);
  assert.match(jobs[0]!, /Q4_K_M\.gguf$/);
  assert.deepEqual(await svc.installed(), [nemo.id]);
  const r = await svc.decide({ prompt: "Which tool reads a file?", options: ["write_file", "read_file", "run_command"] });
  assert.equal(r.model, nemo.id);
  assert.equal(r.best, "read_file");
  assert.equal(r.probabilities.length, 3);
  assert.ok(Math.abs(r.probabilities.reduce((a, b) => a + b.p, 0) - 1) < 1e-4);
  assert.ok(r.probabilities[1]!.p > 0.85);
  assert.equal(loads.length, 1);
  assert.match((calls[0] as { prompt: string }).prompt, /A\. write_file\nB\. read_file\nC\. run_command/);
  await svc.decide({ prompt: "Again", options: ["x", "y"] });
  assert.equal(loads.length, 1, "the second call reuses the slot");
  await svc.unload();
  assert.equal(stops.length, 1);
  assert.deepEqual(svc.status(), {});
});

test("DecisionService refuses while a game runs and outside the local-model hours, without loading", async (t) => {
  const { svc, loads, state } = await setup(t, "game");
  await svc.install(nemo);
  await assert.rejects(svc.decide({ prompt: "p", options: ["a", "b"] }), (e: Error & { reason?: string }) => e.reason === "game");
  state.blocked = "hours";
  await assert.rejects(svc.decide({ prompt: "p", options: ["a", "b"] }), (e: Error & { reason?: string }) => e.reason === "hours");
  assert.deepEqual(loads, []);
});

test("topTokens reads both logprobs shapes", () => {
  assert.deepEqual(topTokens({ choices: [{ logprobs: { top_logprobs: [{ " A": -0.2, " B": -1.7 }] } }] }), [{ token: " A", logprob: -0.2 }, { token: " B", logprob: -1.7 }]);
  assert.deepEqual(topTokens({}), []);
});

test("POST /v1/decide answers per-option probabilities with a mocked model, 400 on a bad body, 409 when not installed", async (t) => {
  const { svc } = await setup(t);
  const app = Fastify();
  t.after(() => app.close());
  await decideRoutes(app, { paths: { models: "." } } as unknown as KesherServices, () => svc);
  const missing = await app.inject({ method: "POST", url: "/v1/decide", payload: { prompt: "p", options: ["a", "b"] } });
  assert.equal(missing.statusCode, 409);
  assert.equal(missing.json().reason, "not-installed");
  assert.equal((await app.inject({ method: "POST", url: "/v1/decide", payload: { prompt: "p", options: ["only one"] } })).statusCode, 400);
  await svc.install(nemo);
  const res = await app.inject({ method: "POST", url: "/v1/decide", payload: { prompt: "Pick", options: ["left", "right"] } });
  assert.equal(res.statusCode, 200);
  const body = res.json() as { ok: boolean; best: string; probabilities: Array<{ option: string; p: number }> };
  assert.equal(body.ok, true);
  assert.equal(body.best, "right");
  assert.deepEqual(body.probabilities.map((x) => x.option), ["left", "right"]);
  const cat = await app.inject({ method: "GET", url: "/api/models/decision" });
  const m = (cat.json() as { models: Array<{ id: string; optional: boolean; installed: boolean; preflight: { ok: boolean } }> }).models[0]!;
  assert.equal(m.id, nemo.id);
  assert.equal(m.optional, true);
  assert.equal(m.installed, true);
  await svc.unload();
});
