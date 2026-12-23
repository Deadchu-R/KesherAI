import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JobTarget } from "./device-profile.js";
import { createKesherServer } from "./server.js";
import type { JobProgress } from "@kesher/shared";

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

test("a failed Images request clears its progress and ignores late provider updates", async () => {
  await withServer({ target: "here", reason: "fits", heavy: true }, async (server) => {
    const key = "failed-picture";
    const url = `/api/images/progress/${key}`;
    const progress = { phase: "sampling", step: 2, steps: 4 } satisfies JobProgress;
    let late: (() => void) | undefined;
    const s = server.services as unknown as { registry: { resolve: () => unknown } };
    s.registry.resolve = () => ({
      providerModelId: "picture",
      provider: {
        location: "local",
        generateImage: async ({ onProgress }: { onProgress: (p: JobProgress) => void }) => {
          onProgress(progress);
          late = () => onProgress({ ...progress, step: 3 });
          assert.deepEqual((await server.app.inject({ url })).json(), progress);
          throw new Error("Picture generation failed");
        },
      },
    });
    const result = await server.app.inject({
      url: "/api/images", method: "POST", headers: { "x-kesher-job": key },
      payload: { modelId: "fake/picture", prompt: "a cat", width: 512, height: 512 },
    });
    assert.equal(result.statusCode, 502);
    assert.match(result.json<{ error: string }>().error, /Picture generation failed/);
    assert.deepEqual((await server.app.inject({ url })).json(), {});
    assert.ok(late);
    late();
    assert.deepEqual((await server.app.inject({ url })).json(), {});
  });
});

/** The chat's own computer choice (Conversation.runOn) reaches the target router on every wired route, and a refused one is said. */
test("the editors' 3D routes and the Images route pass the chat's choice and say a refused one", async () => {
  const data = await mkdtemp(join(tmpdir(), "kesher-core-"));
  const server = await createKesherServer({ dataDir: data, autodetect: false, pluginRoots: [] });
  const asked: Array<string | undefined> = [];
  const s = server.services as unknown as { devices: { target: (job: unknown, runOn?: string) => Promise<unknown>; peer: () => undefined } };
  // The router's answer for a pin it refused: the automatic pick (nowhere, on battery) with the refusal named.
  s.devices.target = async (_job, runOn) => (asked.push(runOn), { target: "none", reason: "battery", heavy: true, refused: "game-running", asked: "Desk-PC", here: { ramMb: 0 }, me: "Laptop" });
  s.devices.peer = () => undefined;
  try {
    const chat = (await server.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat", modelId: "fake/m" } })).json<{ id: string }>().id;
    assert.equal((await server.app.inject({ method: "PATCH", url: `/api/conversations/${chat}`, payload: { runOn: "device-abcdef12" } })).statusCode, 200);
    const m = await server.app.inject({ method: "POST", url: `/api/conversations/${chat}/files/model3d`, payload: { image: "shared/a.png" } });
    assert.equal(m.statusCode, 409);
    assert.match(m.json<{ error: string }>().error, /Desk-PC.*game is running on it/, "the refusal is named, not silent");
    const p = await server.app.inject({ method: "POST", url: `/api/conversations/${chat}/files/paint3d`, headers: { "accept-language": "he" }, payload: { model: "3d/a.glb", look: "wood" } });
    assert.equal(p.statusCode, 409);
    assert.match(p.json<{ error: string }>().error, /הבחירה של הצ'אט \(Desk-PC\) לא התקבלה: משחק רץ בו עכשיו/);
    // The Images route: a local picture model asked for from this chat.
    const file = join(data, "models", "image/acme/SDXL-Lite/sdxl-lite.safetensors");
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, "x");
    await server.app.inject({ method: "GET", url: "/api/models" });
    const img = await server.app.inject({ method: "POST", url: `/api/images?conversation=${chat}`, payload: { modelId: "sdcpp/acme/SDXL-Lite/sdxl-lite.safetensors", prompt: "a cat", width: 512, height: 512, steps: 4 } });
    assert.equal(img.statusCode, 409, img.body);
    assert.match(img.json<{ error: string }>().error, /Desk-PC.*game is running on it/);
    assert.deepEqual(asked, ["device-abcdef12", "device-abcdef12", "device-abcdef12"]);
    // A chat on auto asks with no choice, and the target route answers the choice and the note for the card.
    await server.app.inject({ method: "PATCH", url: `/api/conversations/${chat}`, payload: { runOn: null } });
    const t = (await server.app.inject({ url: `/api/devices/target?kind=image&conversation=${chat}` })).json<{ runOn?: string; note?: string }>();
    assert.equal(asked.at(-1), undefined);
    assert.equal(t.runOn, undefined);
    const pinned = (await server.app.inject({ url: "/api/devices/target?kind=image&runOn=here" })).json<{ runOn?: string; note?: string }>();
    assert.equal(pinned.runOn, "here");
    assert.match(pinned.note ?? "", /was not used/);
  } finally {
    await server.close();
  }
});
