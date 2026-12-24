import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { EXPOSURE_AREAS, exposureAreaOf } from "@kesher/shared";
import { ToolExposure, needsOwnerYes } from "./tool-exposure.js";
import { exposureMcpTools } from "./mcp-exposure-tools.js";
import { waitFor } from "./test-util.js";

/** A tool that answers with `out`, or waits for `gate` first. */
function tool(name: string, risk: AgentTool["risk"], run?: AgentTool["run"], extra: Partial<AgentTool> = {}): AgentTool {
  return {
    risk,
    spec: { name, description: `Does ${name}. More words after the first sentence.`, inputSchema: { type: "object", properties: { prompt: { type: "string" } }, required: ["prompt"], additionalProperties: false } },
    run: run ?? (async (i) => ({ output: `${name}:${String(i.prompt)}`, assetIds: ["a1"] })),
    ...extra,
  };
}

function rig(over: { tools?: AgentTool[]; on?: boolean; switches?: Record<string, boolean>; t?: { v: number } } = {}) {
  const t = over.t ?? { v: 1_000_000 };
  const state = { on: over.on ?? true, switches: over.switches ?? {}, tools: over.tools ?? [tool("generate_image", "safe"), tool("design_canvas_status", "read"), tool("unity_blockout", "write"), tool("run_command", "exec"), tool("unity_script_eval", "exec"), tool("make_3d", "safe")] };
  let n = 0;
  const x = new ToolExposure({ catalog: () => state.tools, switches: () => state.switches, allowed: () => state.on, now: () => t.v, id: () => `xj-${++n}`, scrub: (s) => s.replaceAll("/home/someone", "~") });
  return { x, state, t };
}

test("the remote capture tools (status, set, measure) are in the Remote control area, which does not change files", () => {
  for (const n of ["remote_capture_status", "remote_capture_set", "remote_capture_measure"]) assert.equal(exposureAreaOf(n), "remote", n);
  assert.equal(EXPOSURE_AREAS.find((a) => a.id === "remote")!.changesFiles, false);
});

test("registry: only tools of an area that is on are listed; areas that change files start off; unknown names are not exposed", () => {
  const { x } = rig();
  assert.deepEqual(x.list({}).map((t) => t.name), ["design_canvas_status"]);
  assert.equal(x.areas().find((a) => a.id === "pictures")!.on, false);
  const on = rig({ switches: { pictures: true, engines: true, "3d": true } });
  assert.deepEqual(on.x.list({}).map((t) => t.name).sort(), ["design_canvas_status", "generate_image", "make_3d", "unity_blockout"]);
  assert.deepEqual(on.x.list({ area: "engines" }).map((t) => t.name), ["unity_blockout"]);
  assert.equal(on.x.list({ query: "make_3d" }).length, 1);
  // run_command and the script-eval tool are in no area, whatever the switches say.
  assert.ok(!on.x.list({}).some((t) => t.name === "run_command" || t.name === "unity_script_eval"));
});

test("registry: a new tool in the catalog is reachable at once, with its schema when asked by name", () => {
  const { x, state } = rig({ switches: { video: true } });
  assert.equal(x.list({ area: "video" }).length, 0);
  state.tools = [...state.tools, tool("generate_video", "safe")];
  const one = x.list({ name: "generate_video" });
  assert.equal(one.length, 1);
  assert.equal(one[0]!.area, "video");
  assert.ok(one[0]!.inputSchema);
  assert.equal(x.list({ area: "video" })[0]!.inputSchema, undefined);
  assert.equal(x.list({ area: "video" })[0]!.description, "Does generate_video.");
});

test("gating: the master switch refuses everything; an area that is off, an unknown tool and bad arguments are refused with a reason", async () => {
  const r = rig({ switches: { pictures: true } });
  r.state.on = false;
  const off = await r.x.call("design_canvas_status", { prompt: "x" });
  assert.equal(off.ok, false);
  assert.match((off as { error: string }).error, /Claude connector may read and run/);
  assert.deepEqual(r.x.list({}), []);
  r.state.on = true;
  assert.match(((await r.x.call("make_3d", { prompt: "x" })) as { error: string }).error, /"3d" area is off/);
  assert.match(((await r.x.call("run_command", { prompt: "x" })) as { error: string }).error, /No tool/);
  assert.match(((await r.x.call("generate_image", {})) as { error: string }).error, /"prompt" is required/);
  assert.match(((await r.x.call("generate_image", { prompt: "x", extra: 1 })) as { error: string }).error, /not an argument/);
  assert.ok(r.x.status().log.some((l) => l.result === "refused"));
});

test("a read-only or safe tool runs at once and answers with its text and asset ids; text is scrubbed", async () => {
  const r = rig({ switches: { pictures: true }, tools: [tool("generate_image", "safe", async () => ({ output: "saved in /home/someone/x.png", assetIds: ["a1"], videoIds: ["v1"] }))] });
  const c = await r.x.call("generate_image", { prompt: "cat" });
  assert.equal(c.ok, true);
  const job = (c as { job: { state: string; text: string; assetIds: string[] } }).job;
  assert.equal(job.state, "done");
  assert.equal(job.text, "saved in ~/x.png");
  assert.deepEqual(job.assetIds, ["a1", "v1"]);
});

test("approvals: a write tool waits for the owner's yes and runs only after it; Deny ends it; MCP has no way to answer", async () => {
  const ran: string[] = [];
  const r = rig({ switches: { engines: true }, tools: [tool("unity_blockout", "write", async (i) => (ran.push(String(i.prompt)), { output: "built" }))] });
  const c = await r.x.call("unity_blockout", { prompt: "level 1" });
  const job = (c as { job: { jobId: string; state: string; preview?: string } }).job;
  assert.equal(job.state, "awaiting_approval");
  assert.match(job.preview!, /level 1/);
  assert.deepEqual(ran, []);
  assert.equal(r.x.status().pending.length, 1);
  assert.equal(r.x.job(job.jobId)!.state, "awaiting_approval");
  // Polling and cancelling are the caller's; allowing is the owner's (decide is not on any MCP tool).
  const names = exposureMcpTools(r.x).map((t) => t.name);
  assert.deepEqual(names, ["kesher_tools", "kesher_call", "kesher_job"]);
  assert.equal(r.x.decide(job.jobId, "allow")!.state, "running");
  await waitFor(() => r.x.job(job.jobId)?.state === "done");
  assert.equal(r.x.job(job.jobId)!.state, "done");
  assert.deepEqual(ran, ["level 1"]);
  assert.equal(r.x.decide(job.jobId, "allow"), undefined);
  const second = (await r.x.call("unity_blockout", { prompt: "two" })) as { job: { jobId: string } };
  assert.equal(r.x.decide(second.job.jobId, "deny")!.state, "denied");
  assert.deepEqual(ran, ["level 1"]);
});

test("approvals: 'allow for N minutes' lets the next calls of that tool run, and ends on time; a tool that asks first also waits", async () => {
  const r = rig({ switches: { engines: true }, tools: [tool("unity_blockout", "write"), tool("unity_status", "read", undefined, { askFirst: (i) => (i.prompt === "big" ? "5 GB" : undefined) })] });
  const first = (await r.x.call("unity_blockout", { prompt: "a" })) as { job: { jobId: string } };
  r.x.decide(first.job.jobId, "allow", 10);
  const next = (await r.x.call("unity_blockout", { prompt: "b" })) as { job: { state: string } };
  assert.equal(next.job.state, "done");
  r.t.v += 11 * 60_000;
  assert.equal(((await r.x.call("unity_blockout", { prompt: "c" })) as { job: { state: string } }).job.state, "awaiting_approval");
  assert.equal(((await r.x.call("unity_status", { prompt: "small" })) as { job: { state: string } }).job.state, "done");
  assert.equal(((await r.x.call("unity_status", { prompt: "big" })) as { job: { state: string } }).job.state, "awaiting_approval");
  assert.equal(needsOwnerYes(tool("t", "exec"), {}), true);
  assert.equal(needsOwnerYes(tool("t", "safe"), {}), false);
});

test("approvals: a call nobody answers expires, and too many waiting calls are refused", async () => {
  const r = rig({ switches: { engines: true }, tools: [tool("unity_blockout", "write")] });
  const c = (await r.x.call("unity_blockout", { prompt: "a" })) as { job: { jobId: string } };
  r.t.v += 11 * 60_000;
  assert.equal(r.x.job(c.job.jobId)!.state, "expired");
  assert.equal(r.x.decide(c.job.jobId, "allow"), undefined);
  for (let i = 0; i < 20; i++) assert.equal((await r.x.call("unity_blockout", { prompt: String(i) })).ok, true);
  assert.match(((await r.x.call("unity_blockout", { prompt: "21" })) as { error: string }).error, /Too many/);
});

test("job polling: a long tool answers with a job id, kesher_job follows it to done; a failure and a cancel are reported", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const r = rig({ switches: { video: true }, tools: [tool("generate_video", "safe", async () => (await gate, { output: "clip ready", videoIds: ["v9"] }))] });
  const c = (await r.x.call("generate_video", { prompt: "waves" }, { waitMs: 20 })) as { job: { jobId: string; state: string } };
  assert.equal(c.job.state, "running");
  const tools = exposureMcpTools(r.x);
  const poll = tools.find((t) => t.name === "kesher_job")!;
  const read = async (args: Record<string, unknown>) => JSON.parse((await poll.run(args, new AbortController().signal))[0]!.text) as { state: string; text?: string; assetIds?: string[]; next: string };
  assert.equal((await read({ jobId: c.job.jobId })).state, "running");
  release();
  await new Promise((res) => setTimeout(res, 5));
  const done = await read({ jobId: c.job.jobId });
  assert.equal(done.state, "done");
  assert.equal(done.text, "clip ready");
  assert.deepEqual(done.assetIds, ["v9"]);
  await assert.rejects(() => poll.run({ jobId: "xj-nope" }, new AbortController().signal), /No such job/);

  const bad = rig({ switches: { video: true }, tools: [tool("generate_video", "safe", async () => { throw new Error("no GPU at /home/someone"); })] });
  const f = (await bad.x.call("generate_video", { prompt: "x" })) as { job: { state: string; error: string } };
  assert.equal(f.job.state, "failed");
  assert.equal(f.job.error, "no GPU at ~");

  let aborted = false;
  const slow = rig({ switches: { video: true }, tools: [tool("generate_video", "safe", (_i, ctx) => new Promise((_res, rej) => ctx.signal.addEventListener("abort", () => { aborted = true; rej(new Error("stopped")); })))] });
  const s = (await slow.x.call("generate_video", { prompt: "x" }, { waitMs: 10 })) as { job: { jobId: string } };
  assert.equal(slow.x.cancel(s.job.jobId)!.state, "cancelled");
  await waitFor(() => aborted);
  assert.equal(aborted, true);
  assert.equal(slow.x.job(s.job.jobId)!.state, "cancelled");
});

test("long output is cut, old jobs are forgotten after an hour, and the status shows areas, pending, recent and the log", async () => {
  const r = rig({ switches: { pictures: true }, tools: [tool("generate_image", "safe", async () => ({ output: "x".repeat(9000) }))] });
  const c = (await r.x.call("generate_image", { prompt: "a" })) as { job: { jobId: string; text: string } };
  assert.ok(c.job.text.length < 6200 && /characters cut/.test(c.job.text));
  const st = r.x.status();
  assert.equal(st.connectorOn, true);
  assert.equal(st.areas.find((a) => a.id === "pictures")!.tools, 1);
  assert.equal(st.recent.length, 1);
  assert.equal(st.log[0]!.result, "ok");
  r.t.v += 61 * 60_000;
  assert.equal(r.x.job(c.job.jobId), undefined);
});

test("MCP tools: kesher_tools lists areas, then tools; kesher_call returns the job with a next line or throws the refusal", async () => {
  const r = rig({ switches: { pictures: true } });
  const [find, call] = exposureMcpTools(r.x);
  const sig = new AbortController().signal;
  const dir = JSON.parse((await find!.run({}, sig))[0]!.text) as { areas: Array<{ id: string; on: boolean }>; tools: unknown[]; note?: string };
  assert.equal(dir.areas.length, 10);
  assert.equal(dir.tools.length, 0);
  assert.ok(dir.note);
  const pics = JSON.parse((await find!.run({ area: "pictures" }, sig))[0]!.text) as { tools: Array<{ name: string }> };
  assert.deepEqual(pics.tools.map((t) => t.name), ["generate_image"]);
  const off = JSON.parse((await find!.run({ area: "video" }, sig))[0]!.text) as { note: string };
  assert.match(off.note, /off/);
  const ok = JSON.parse((await call!.run({ tool: "generate_image", arguments: { prompt: "cat" } }, sig))[0]!.text) as { state: string; next: string };
  assert.equal(ok.state, "done");
  assert.match(ok.next, /Done/);
  await assert.rejects(() => call!.run({ tool: "make_3d", arguments: { prompt: "x" } }, sig), /area is off/);
  assert.deepEqual(exposureMcpTools(undefined), []);
});

test("computer control tools: own area (off by default), every call waits for the owner, never allowed for a while", async () => {
  assert.equal(exposureAreaOf("computer_click"), "computer");
  assert.equal(exposureAreaOf("computer_invoke"), "computer");
  assert.equal(EXPOSURE_AREAS.find((a) => a.id === "computer")!.changesFiles, true);
  const click = tool("computer_click", "read", async () => ({ output: "clicked" }));
  assert.equal(needsOwnerYes(click, { prompt: "x" }), true);
  const { x } = rig({ tools: [click], switches: {} });
  const off = await x.call("computer_click", { prompt: "x" });
  assert.equal(off.ok, false);
  const { x: on } = rig({ tools: [click], switches: { computer: true } });
  const first = await on.call("computer_click", { prompt: "x" });
  assert.ok(first.ok && first.job.state === "awaiting_approval");
  if (first.ok) on.decide(first.job.jobId, "allow", 30);
  const second = await on.call("computer_click", { prompt: "x" });
  assert.ok(second.ok && second.job.state === "awaiting_approval", "a 30-minute allowance does not carry over");
});

test("jobs outlive a restart: a finished one keeps its answer, a running or waiting one is ended and never runs", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "kesher-xj-")), "connector-jobs.json");
  let runs = 0;
  const tools = [
    tool("design_canvas_status", "read"),
    tool("generate_image", "safe", () => new Promise(() => undefined)),
    tool("unity_blockout", "write", async () => ({ output: String(++runs) })),
  ];
  const deps = { catalog: () => tools, switches: () => ({ pictures: true, engines: true }), allowed: () => true, file };
  const first = new ToolExposure(deps);
  const ids: string[] = [];
  for (const name of ["design_canvas_status", "generate_image", "unity_blockout"]) {
    const r = await first.call(name, { prompt: "x" }, { waitMs: 20 });
    assert.ok(r.ok);
    ids.push(r.job.jobId);
  }
  await first.flush();
  const next = new ToolExposure(deps);
  assert.deepEqual(ids.map((id) => next.job(id)!.state), ["done", "failed", "expired"]);
  assert.equal(next.job(ids[0]!)!.text, "design_canvas_status:x");
  assert.equal(next.decide(ids[2]!, "allow"), undefined);
  assert.equal(next.status().pending.length, 0);
  assert.equal(runs, 0);
});

test("a single tool switched off is not listed or called, and the status says so", async () => {
  let ran = 0;
  const tools = [tool("design_canvas_status", "read", async () => ({ output: String(++ran) })), tool("generate_image", "safe")];
  const x = new ToolExposure({ catalog: () => tools, switches: () => ({ pictures: true }), off: () => ["design_canvas_status"], allowed: () => true });
  assert.deepEqual(x.list({}).map((t) => t.name), ["generate_image"]);
  const r = await x.call("design_canvas_status", { prompt: "x" });
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error : "", /switched "design_canvas_status" off/);
  assert.equal(ran, 0);
  const names = x.status().areas.flatMap((a) => a.names ?? []);
  assert.deepEqual(names.find((n) => n.name === "design_canvas_status"), { name: "design_canvas_status", on: false });
  assert.equal(names.find((n) => n.name === "generate_image")!.on, true);
});
