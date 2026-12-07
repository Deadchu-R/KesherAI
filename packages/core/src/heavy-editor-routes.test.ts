import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JobTarget } from "./device-profile.js";
import { createKesherServer } from "./server.js";

/**
 * The laptop guard on the editors' ComfyUI graphs (CH-15, routes/files.ts) and the Images page's progress route
 * (routes/generate.ts): on battery with no computer online, a 3D model or a painting is refused in plain words
 * before anything runs, and the painting names the computer that could do it.
 */
async function withServer(t: JobTarget, run: (server: Awaited<ReturnType<typeof createKesherServer>>, chat: string) => Promise<void>) {
  const server = await createKesherServer({ dataDir: await mkdtemp(join(tmpdir(), "kesher-core-")), autodetect: false, pluginRoots: [] });
  const s = server.services as unknown as { devices: { target: () => Promise<unknown>; peer: () => undefined } };
  s.devices.target = async () => ({ ...t, me: "Laptop", here: { ramMb: 0 } });
  s.devices.peer = () => undefined;
  try {
    const chat = (await server.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat", modelId: "fake/m" } })).json<{ id: string }>().id;
    await run(server, chat);
  } finally {
    await server.close();
  }
}

test("on battery with no computer online, the editors' 3D model and painting are refused, nothing runs", async () => {
  await withServer({ target: "none", reason: "battery", heavy: true }, async (server, chat) => {
    const m = await server.app.inject({ method: "POST", url: `/api/conversations/${chat}/files/model3d`, payload: { image: "shared/a.png" } });
    assert.equal(m.statusCode, 409);
    assert.equal(m.json<{ code: string }>().code, "device-guard");
    assert.match(m.json<{ error: string }>().error, /battery/);
    const p = await server.app.inject({ method: "POST", url: `/api/conversations/${chat}/files/paint3d`, headers: { "accept-language": "he" }, payload: { model: "3d/a.glb", look: "wood" } });
    assert.equal(p.statusCode, 409);
    assert.match(p.json<{ error: string }>().error, /סוללה/);
  });
});

test("the painting names the strong computer it cannot be sent to", async () => {
  await withServer({ target: "peer", reason: "battery", heavy: true, id: "pc", name: "Desk-PC" }, async (server, chat) => {
    const p = await server.app.inject({ method: "POST", url: `/api/conversations/${chat}/files/paint3d`, payload: { model: "3d/a.glb", look: "wood" } });
    assert.equal(p.statusCode, 409);
    assert.match(p.json<{ error: string }>().error, /Desk-PC can paint it/);
  });
});

test("the Images progress route answers an empty object for an unknown request", async () => {
  await withServer({ target: "here", reason: "fits", heavy: true }, async (server) => {
    const r = await server.app.inject({ url: "/api/images/progress/3f2a9c1e-7b1d-4e0a" });
    assert.equal(r.statusCode, 200);
    assert.deepEqual(r.json(), {});
  });
});
