import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool, ToolContext } from "@kesher/agent";
import type { JobTarget } from "./device-profile.js";
import { MAX_SEND_BYTES } from "./heavy-route.js";
import { createKesherServer } from "./server.js";

/**
 * `POST /api/devices/heavy-run` (CH-15, heavy-route.ts): another of the user's computers sends heavy work here. It is
 * behind the same token as every route, refuses when this computer cannot carry the job either (on battery), refuses
 * bad input, and runs a picture-based tool in its own folder with the picture it was sent.
 */
async function withServer(t: JobTarget, run: (server: Awaited<ReturnType<typeof createKesherServer>>, seen: { input?: Record<string, unknown>; ctx?: ToolContext }) => Promise<void>) {
  const server = await createKesherServer({ dataDir: await mkdtemp(join(tmpdir(), "kesher-core-")), autodetect: false, pluginRoots: [] });
  const seen: { input?: Record<string, unknown>; ctx?: ToolContext } = {};
  const tool = (name: string): AgentTool => ({
    risk: "safe",
    spec: { name, description: "", inputSchema: { type: "object", properties: {} } },
    run: async (input, ctx) => {
      Object.assign(seen, { input, ctx });
      ctx.jobProgress?.({ phase: "sampling", step: 1, steps: 4 });
      return { output: "made", assetIds: ["a1"] };
    },
  });
  const s = server.services as unknown as { devices: { target: () => Promise<unknown> }; conversations: { mediaTools: () => { tools: AgentTool[] } } };
  s.devices.target = async () => ({ ...t, me: "Desk-PC", here: { ramMb: 0 } });
  s.conversations.mediaTools = () => ({ tools: [tool("generate_image"), tool("make_3d")] });
  try {
    await run(server, seen);
  } finally {
    await server.close();
  }
}

const here: JobTarget = { target: "here", reason: "fits", heavy: true };

test("heavy-run needs the token from another computer", async () => {
  await withServer(here, async (server) => {
    const payload = { tool: "generate_image", input: { prompt: "a cat" } };
    const remote = { method: "POST" as const, url: "/api/devices/heavy-run", remoteAddress: "192.168.1.20", payload };
    assert.equal((await server.app.inject(remote)).statusCode, 401);
    assert.equal((await server.app.inject({ ...remote, headers: { authorization: "Bearer wrong" } })).statusCode, 401);
    const token = server.services.config.remote.token!;
    const ok = await server.app.inject({ ...remote, headers: { authorization: `Bearer ${token}` } });
    assert.equal(ok.statusCode, 200);
    assert.match(ok.json<{ id: string }>().id, /^[\w-]+$/);
    for (const url of ["/api/devices/heavy-run/x", "/api/devices/heavy-run/x/files/0"]) {
      assert.equal((await server.app.inject({ method: "GET", url, remoteAddress: "192.168.1.20" })).statusCode, 401, url);
    }
  });
});

test("heavy-run refuses when this computer is on battery, so a job never bounces back", async () => {
  await withServer({ target: "none", reason: "battery", heavy: true }, async (server, seen) => {
    const r = await server.app.inject({ method: "POST", url: "/api/devices/heavy-run", payload: { tool: "generate_image", input: { prompt: "x" } } });
    assert.equal(r.statusCode, 409);
    assert.equal(r.json<{ code: string }>().code, "device-guard");
    assert.match(r.json<{ error: string }>().error, /^Desk-PC cannot take it now: .*on battery/);
    assert.equal(seen.input, undefined);
  });
  await withServer({ target: "peer", reason: "battery", heavy: true, id: "other", name: "Other" }, async (server) => {
    assert.equal((await server.app.inject({ method: "POST", url: "/api/devices/heavy-run", payload: { tool: "generate_image", input: {} } })).statusCode, 409);
  });
});

test("heavy-run refuses bad input", async () => {
  await withServer(here, async (server, seen) => {
    const post = (payload: object) => server.app.inject({ method: "POST", url: "/api/devices/heavy-run", payload });
    for (const tool of [undefined, "read_file", "__proto__", "constructor", 42]) assert.equal((await post({ tool, input: {} })).statusCode, 400, String(tool));
    // A picture-based tool without its picture, or with a broken or too large one.
    for (const file of [undefined, { name: "a.png" }, { name: "a.png", data: "%%%" }, { name: "a.png", data: "A".repeat(Math.ceil(MAX_SEND_BYTES / 3) * 4 + 4) }]) {
      assert.equal((await post({ tool: "make_3d", input: { image: "a.png" }, file })).statusCode, 400);
    }
    // A tool this computer is not set up for.
    assert.equal((await post({ tool: "make_music", input: {} })).statusCode, 404);
    assert.equal(seen.input, undefined);
    // Input that is not an object runs with nothing in it; a download "yes" never arrives.
    const r = await post({ tool: "generate_image", input: ["x"] });
    assert.equal(r.statusCode, 200);
    await new Promise((res) => setImmediate(res));
    assert.deepEqual(seen.input, {});
    await post({ tool: "generate_image", input: { prompt: "p", download: true } });
    await new Promise((res) => setImmediate(res));
    assert.deepEqual(seen.input, { prompt: "p" });
    assert.equal((await server.app.inject({ method: "GET", url: "/api/devices/heavy-run/nope" })).statusCode, 404);
  });
});

test("a picture-based job runs in its own folder with the sent picture, and reports its progress", async () => {
  await withServer(here, async (server, seen) => {
    const r = await server.app.inject({ method: "POST", url: "/api/devices/heavy-run", payload: { tool: "make_3d", input: { image: "C:/secret/x.png", download: true }, file: { name: "../cup.png", data: "AQID" } } });
    assert.equal(r.statusCode, 200);
    const { id } = r.json<{ id: string }>();
    await new Promise((res) => setImmediate(res));
    assert.deepEqual(seen.input, { image: "cup.png" });
    assert.equal(seen.ctx?.forwardedHeavyJob, true);
    assert.ok(seen.ctx?.workspace?.includes("kesher-heavy-"));
    const job = (await server.app.inject({ method: "GET", url: `/api/devices/heavy-run/${id}` })).json<{ state: string; tick: number; job: unknown }>();
    assert.equal(job.state, "done");
    assert.equal(job.tick, 1);
    assert.deepEqual(job.job, { phase: "sampling", step: 1, steps: 4 });
    // The job made no file in its folder, so none is served.
    assert.equal((await server.app.inject({ method: "GET", url: `/api/devices/heavy-run/${id}/files/0` })).statusCode, 404);
  });
});
