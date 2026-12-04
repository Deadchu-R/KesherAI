import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { HarnessJobs, engineHarnessChat, readSse } from "./harness-run.js";
import type { HarnessResult } from "./model-harness.js";

test("readSse: deltas, usage, a line cut between reads, [DONE] and noise", () => {
  const a = readSse('data: {"choices":[{"delta":{"content":"He"}}]}\n\ndata: {"choices":[{"delta":{"content":"llo"}}]}\n: keep-alive\ndata: {"choi');
  assert.deepEqual(a.texts, ["He", "llo"]);
  assert.equal(a.rest, 'data: {"choi');
  const b = readSse(`${a.rest}ces":[{"delta":{}}],"usage":{"prompt_tokens":12,"completion_tokens":3}}\ndata: [DONE]\n`);
  assert.deepEqual(b, { texts: [], usage: { prompt: 12, completion: 3 }, rest: "" });
});

test("engineHarnessChat streams from a server, times the first token and sends no cache or thinking", async () => {
  let body: Record<string, unknown> = {};
  const srv = createServer((req, res) => {
    let raw = "";
    req.on("data", (c: Buffer) => (raw += c.toString()));
    req.on("end", () => {
      body = JSON.parse(raw) as Record<string, unknown>;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"ok "}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"done"}}],"usage":{"prompt_tokens":5,"completion_tokens":2}}\n\ndata: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const port = (srv.address() as { port: number }).port;
    let firsts = 0;
    const r = await engineHarnessChat(`http://127.0.0.1:${port}/v1`, "k")({ system: "s", prompt: "p", maxTokens: 9, temperature: 0.2, seed: 1 }, () => firsts++);
    assert.deepEqual(r, { text: "ok done", promptTokens: 5, outputTokens: 2 });
    assert.equal(firsts, 1);
    assert.equal(body.cache_prompt, false);
    assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
  } finally { srv.close(); }
});

test("HarnessJobs: one at a time, the state follows the run, errors are kept", async () => {
  const jobs = new HarnessJobs();
  assert.deepEqual(jobs.get("m"), { state: "idle" });
  let release!: (r: HarnessResult) => void;
  const result = { model: "m", speed: [], json: { passed: 1, total: 1 }, hebrew: [] } as HarnessResult;
  assert.equal(jobs.start("m", () => new Promise((r) => (release = r))), true);
  assert.equal(jobs.get("m").state, "running");
  assert.equal(jobs.start("other", async () => result), false);
  release(result);
  await new Promise((r) => setImmediate(r));
  assert.equal(jobs.get("m").state, "done");
  assert.equal(jobs.busy, false);
  jobs.start("bad", async () => { throw new Error("engine gone"); });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual({ ...jobs.get("bad") }, { state: "error", at: (jobs.get("bad") as { at: number }).at, error: "engine gone" });
});
