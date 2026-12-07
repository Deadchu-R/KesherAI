import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentTool, ToolContext } from "@kesher/agent";
import type { JobTarget } from "./device-profile.js";
import { HeavyJobs, forwardInput, guardHeavyTools, heavyRefusal, type HeavyRouteDeps } from "./heavy-route.js";

const ctx = (): ToolContext => ({ signal: new AbortController().signal, recordChange: () => undefined });
const tool = (name: string, ran: string[]): AgentTool => ({
  risk: "safe",
  spec: { name, description: "", inputSchema: { type: "object", properties: {} } },
  run: async () => (ran.push(name), { output: "made here", assetIds: ["local1"] }),
});
const deps = (t: JobTarget, extra: Partial<HeavyRouteDeps> = {}): HeavyRouteDeps => ({
  target: async () => t,
  peer: (id) => (id === "pc" ? { name: "Desk-PC", url: "http://pc:7420/", token: "tok" } : undefined),
  saveAsset: async (_d, mime) => `saved-${mime}`,
  pollMs: 1,
  ...extra,
});

test("heavy tools run here when this computer can carry them; light tools are never wrapped", async () => {
  const ran: string[] = [];
  const tools = [tool("generate_image", ran), tool("read_file", ran)];
  const plain = tools[1]!.run;
  guardHeavyTools(tools, deps({ target: "here", reason: "fits", heavy: true }));
  assert.equal(tools[1]!.run, plain);
  assert.equal((await tools[0]!.run({}, ctx())).output, "made here");
  assert.deepEqual(ran, ["generate_image"]);
});

test("on battery with no strong computer online: refused in plain words, nothing runs", async () => {
  const ran: string[] = [];
  const tools = [tool("make_music", ran)];
  guardHeavyTools(tools, deps({ target: "none", reason: "battery", heavy: true }));
  const r = await tools[0]!.run({}, ctx());
  assert.deepEqual(ran, []);
  assert.match(r.output, /^Not run: .*on battery.*charger/);
  assert.equal(r.assetIds, undefined);
});

test("a tool that starts from a picture here is refused and names the computer that could run it", async () => {
  const ran: string[] = [];
  const tools = [tool("animate_picture", ran)];
  guardHeavyTools(tools, deps({ target: "peer", reason: "low-vram", heavy: true, id: "pc", name: "Desk-PC" }));
  const r = await tools[0]!.run({}, ctx());
  assert.deepEqual(ran, []);
  assert.match(r.output, /Desk-PC can run it/);
  assert.match(r.output, /graphics memory/);
});

test("short of graphics memory with no stronger computer online: runs here as before", async () => {
  const ran: string[] = [];
  const tools = [tool("generate_image", ran)];
  guardHeavyTools(tools, deps({ target: "none", reason: "low-vram", heavy: true }));
  assert.equal((await tools[0]!.run({}, ctx())).output, "made here");
});

test("a cloud or other-computer model is left alone (runsHere false)", async () => {
  const ran: string[] = [];
  const tools = [tool("generate_image", ran)];
  guardHeavyTools(tools, deps({ target: "none", reason: "battery", heavy: true }), () => false);
  assert.equal((await tools[0]!.run({}, ctx())).output, "made here");
});

test("sent to the strong PC: started there, polled, files copied back with this computer's ids", async () => {
  const ran: string[] = [];
  const calls: string[] = [];
  let polls = 0;
  const fake = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    assert.equal((init?.headers as Record<string, string>).authorization, "Bearer tok");
    if (url.endsWith("/api/devices/heavy-run")) {
      const body = JSON.parse(String(init?.body)) as { tool: string; input: Record<string, unknown> };
      assert.equal(body.tool, "generate_video");
      assert.deepEqual(body.input, { prompt: "a cat", seconds: 2 });
      return Response.json({ id: "job-1" });
    }
    if (url.endsWith("/api/devices/heavy-run/job-1")) {
      return Response.json(++polls < 2 ? { state: "running" } : { state: "done", result: { output: "Generated a video.", videoIds: ["v1", "../etc"], promptUsed: "a cat" } });
    }
    if (url.endsWith("/api/assets/v1")) return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "video/mp4" } });
    return new Response("no", { status: 404 });
  }) as typeof fetch;
  const tools = [tool("generate_video", ran)];
  guardHeavyTools(tools, deps({ target: "peer", reason: "battery", heavy: true, id: "pc", name: "Desk-PC" }, { fetch: fake }));
  const r = await tools[0]!.run({ prompt: "a cat", seconds: 2, download: true }, ctx());
  assert.deepEqual(ran, []);
  assert.deepEqual(r.videoIds, ["saved-video/mp4"]);
  assert.equal(r.promptUsed, "a cat");
  assert.match(r.output, /^Made on Desk-PC/);
  // The bad id was never put into a URL.
  assert.ok(!calls.some((c) => c.includes("etc")));
});

test("when sending fails, it says so and still does not run here", async () => {
  const ran: string[] = [];
  const fake = (async () => Response.json({ error: "Desk-PC cannot take it now" }, { status: 409 })) as unknown as typeof fetch;
  const tools = [tool("generate_image", ran)];
  guardHeavyTools(tools, deps({ target: "peer", reason: "battery", heavy: true, id: "pc", name: "Desk-PC" }, { fetch: fake }));
  const r = await tools[0]!.run({ prompt: "x" }, ctx());
  assert.deepEqual(ran, []);
  assert.match(r.output, /^Not run: sending it to Desk-PC failed \(Desk-PC cannot take it now\)/);
});

test("forwardInput keeps plain values and drops a download yes", () => {
  assert.deepEqual(forwardInput({ prompt: "p", width: 512, download: true, nested: { a: 1 }, "bad key": "x", n: Number.NaN }), { prompt: "p", width: 512 });
});

test("the refusal reads in Hebrew and English", () => {
  assert.match(heavyRefusal({ target: "none", reason: "battery" }, "image", "he"), /לא הופעל: יצירת תמונות.*סוללה/);
  assert.match(heavyRefusal({ target: "none", reason: "low-vram" }, "video", "en"), /making videos: .*graphics memory.*cloud model/);
});

test("HeavyJobs runs a job once, keeps its answer, and Stop aborts it", async () => {
  const jobs = new HeavyJobs();
  const id = jobs.start("make_sound", async () => ({ output: "ok", audioIds: ["a"] }))!;
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(jobs.get(id), { state: "done", result: { output: "ok", audioIds: ["a"] } });
  let aborted = false;
  const slow = jobs.start("generate_video", (signal) => new Promise((_, reject) => signal.addEventListener("abort", () => ((aborted = true), reject(new Error("Stopped."))))))!;
  assert.equal(jobs.cancel(slow), true);
  await new Promise((r) => setImmediate(r));
  assert.equal(aborted, true);
  assert.equal(jobs.get(slow)?.state, "error");
  assert.equal(jobs.get("nope"), undefined);
});
