import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderFactory } from "@kesher/providers";
import { createKesherServer } from "../server.js";
import { media } from "./media-prep.js";
import type { PrepRunner } from "../media-prep.js";

const idle: ProviderFactory = {
  type: "idle",
  displayName: "Idle",
  categories: ["chat"],
  create: (config) => ({
    id: config.id,
    name: "Idle",
    location: "local",
    capabilities: { chat: true, tools: true },
    checkHealth: async () => true,
    listModels: async () => [{ id: `${config.id}/m`, providerId: config.id, providerModelId: "m", name: "m", category: "chat", location: "local" }],
    chatWithTools: async () => ({ text: "ok", toolCalls: [] }),
  }),
};

test("media prep routes: path guard, cache hit, Range, and the phone needs its key", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-mp-"));
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  server.services.registry.registerFactory(idle);
  const app = server.app;
  let runs = 0;
  let lastFilter = "";
  media.runner = {
    probe: async () => "Duration: 00:00:02.00\n  Stream #0:0: Video: h264, 640x360, 25 fps\n  Stream #0:1: Audio: aac, 44100 Hz",
    run: async (args) => {
      runs++;
      await writeFile(args.at(-1)!, "0123456789");
    },
    stream: async (a, onData) => {
      if (a.includes("-filter_complex")) {
        lastFilter = a[a.indexOf("-filter_complex") + 1]!;
        await writeFile(a.at(-1)!, "rendered");
      }
      else onData(Buffer.alloc(1024));
    },
  } satisfies PrepRunner;
  try {
    await app.inject({ method: "POST", url: "/api/providers", payload: { id: "idle", type: "idle" } });
    await app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "idle/m" } } });
    const made = await app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat" } });
    const { id } = made.json() as { id: string };
    const folder = ((await app.inject({ url: `/api/conversations/${id}/files` })).json() as { folder: string }).folder;
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "clip.mp4"), "video bytes");
    await writeFile(join(dataDir, "outside.mp4"), "no");
    const post = (path: string, conversation = id) => app.inject({ method: "POST", url: "/api/media/prep", payload: { conversation, path } });

    // Path guard: outside the chat's folder, missing, and no chat.
    for (const bad of ["../outside.mp4", join(dataDir, "outside.mp4")]) assert.equal((await post(bad)).statusCode, 400, bad);
    assert.equal((await post("nope.mp4")).statusCode, 404);
    assert.equal((await post("clip.mp4", "missing")).statusCode, 404);

    const first = (await post("clip.mp4")).json() as { id: string; state: string };
    assert.match(first.id, /^[a-f0-9]{40}$/);
    let st = { state: first.state } as { state: string; ready?: { proxy: boolean } };
    for (let i = 0; i < 100 && st.state !== "done"; i++) {
      await new Promise((r) => setTimeout(r, 20));
      st = (await app.inject({ url: `/api/media/prep/${first.id}` })).json();
    }
    assert.equal(st.state, "done");
    assert.equal(runs, 2);

    // Cache hit: the same file is answered done at once, FFmpeg does not run again.
    const again = (await post("clip.mp4")).json() as { state: string };
    assert.equal(again.state, "done");
    assert.equal(runs, 2);

    // Range.
    const part = await app.inject({ url: `/api/media/${first.id}/proxy`, headers: { range: "bytes=2-5" } });
    assert.equal(part.statusCode, 206);
    assert.equal(part.body, "2345");
    assert.equal(part.headers["content-range"], "bytes 2-5/10");
    assert.equal((await app.inject({ url: `/api/media/${first.id}/proxy` })).body, "0123456789");
    assert.equal((await app.inject({ url: `/api/media/${first.id}/proxy`, headers: { range: "bytes=50-" } })).statusCode, 416);
    assert.equal((await app.inject({ url: `/api/media/${first.id}/peaks` })).rawPayload.length, 4);
    assert.equal((await app.inject({ url: `/api/media/${first.id}/sprite.json` })).json<{ cols: number }>().cols, 20);

    // Export: ids only (a path is refused), the edit is checked, the render lands in the chat's shared/ folder.
    const exp = (body: object) => app.inject({ method: "POST", url: "/api/media/export", payload: { conversation: id, ...body } });
    const edit = { v: 1, video: [{ src: 0, from: 0, to: 1.5 }], lanes: [] };
    assert.equal((await exp({ sources: [join(folder, "clip.mp4")], edit })).statusCode, 400);
    assert.equal((await exp({ sources: ["c".repeat(40)], edit })).statusCode, 404);
    assert.equal((await exp({ sources: [first.id], edit: { v: 1, video: [{ src: 5, from: 0, to: 1 }], lanes: [] } })).statusCode, 400);
    const rendered = await exp({ sources: [first.id], edit, height: 720 });
    assert.equal(rendered.statusCode, 200);
    const { job } = rendered.json() as { job: string };
    let ex = { state: "running" } as { state: string; path?: string };
    for (let i = 0; i < 100 && ex.state === "running"; i++) {
      await new Promise((r) => setTimeout(r, 20));
      ex = (await app.inject({ url: `/api/media/export/${job}` })).json();
    }
    assert.equal(ex.state, "done");
    assert.match(ex.path ?? "", /^shared\/clip-edit\.mp4$/);

    // Sound trim: one range of one prepared file, ids only; the result is a new .m4a in shared/.
    const trim = (body: object) => app.inject({ method: "POST", url: "/api/media/trim", payload: { conversation: id, ...body } });
    assert.equal((await trim({ source: first.id, start: "1", end: 2 })).statusCode, 400);
    assert.equal((await trim({ source: first.id, start: 2, end: 1 })).statusCode, 400);
    assert.equal((await trim({ source: join(folder, "clip.mp4"), start: 0, end: 1 })).statusCode, 400);
    const cut = await trim({ source: first.id, start: 0.5, end: 1.25 });
    assert.equal(cut.statusCode, 200);
    let tr = { state: "running" } as { state: string; path?: string };
    for (let i = 0; i < 100 && tr.state === "running"; i++) {
      await new Promise((r) => setTimeout(r, 20));
      tr = (await app.inject({ url: `/api/media/export/${(cut.json() as { job: string }).job}` })).json();
    }
    assert.equal(tr.state, "done");
    assert.match(tr.path ?? "", /^shared\/clip-edit\.m4a$/);

    // Sound ops on a range: fade/gain accepted through the same route, bad ops refused.
    assert.equal((await trim({ source: first.id, start: 0, end: 1, ops: [] })).statusCode, 400);
    assert.equal((await trim({ source: first.id, start: 0, end: 1, ops: [{ op: "fade", a: 0, b: 0.5, dir: "sideways" }] })).statusCode, 400);
    assert.equal((await trim({ source: first.id, start: 0, end: 1, ops: [{ op: "gain", a: 0, b: 1, db: 30 }] })).statusCode, 400);
    // One export runs at a time (a second gets 429), so each job is waited for before the next starts.
    const finish = async (res: { statusCode: number; json: () => unknown }): Promise<void> => {
      assert.equal(res.statusCode, 200);
      for (let i = 0; i < 100; i++) {
        await new Promise((r) => setTimeout(r, 20));
        if (((await app.inject({ url: `/api/media/export/${(res.json() as { job: string }).job}` })).json() as { state: string }).state === "done") return;
      }
      assert.fail("the export did not finish");
    };
    await finish(await trim({ source: first.id, start: 0, end: 1, ops: [{ op: "fade", a: 0, b: 0.5, dir: "in" }, { op: "fade", a: 0.5, b: 1, dir: "out" }] }));
    await finish(await trim({ source: first.id, start: 0, end: 1, ops: [{ op: "gain", a: 0, b: 1, db: -6 }] }));

    // The sound panel's other tools: cut, normalize (range and whole), mute, speed, each one job and a new file.
    await finish(await trim({ source: first.id, start: 0.5, end: 1, ops: [{ op: "cut", a: 0.5, b: 1 }] }));
    assert.match(lastFilter, /atrim=end=0.5,asetpts=PTS-STARTPTS\[l0_\d+\];\[l0_\d+\]atrim=start=1,/);
    await finish(await trim({ source: first.id, start: 0, end: 2, ops: [{ op: "normalize" }] }));
    assert.match(lastFilter, /loudnorm=I=-16:TP=-1.5:LRA=11,aresample=44100/);
    await finish(await trim({ source: first.id, start: 0.5, end: 1, ops: [{ op: "mute", a: 0.5, b: 1 }] }));
    assert.match(lastFilter, /volume=0:enable='between\(t,0.5,1\)'/);
    await finish(await trim({ source: first.id, start: 0, end: 2, ops: [{ op: "speed", speed: 1.5 }] }));
    assert.match(lastFilter, /atempo=1.5/);
    assert.equal((await trim({ source: first.id, start: 0, end: 2, ops: [{ op: "speed", speed: 3 }] })).statusCode, 400);
    assert.equal((await trim({ source: first.id, start: 0, end: 2, ops: [{ op: "normalize", a: 1 }] })).statusCode, 400);

    // Ids and parts are never paths.
    assert.equal((await app.inject({ url: "/api/media/..%2F..%2Fsecret/proxy" })).statusCode, 400);
    assert.equal((await app.inject({ url: `/api/media/${first.id}/secret` })).statusCode, 400);
    assert.equal((await app.inject({ url: `/api/media/${"b".repeat(40)}/proxy` })).statusCode, 404);

    // From the phone: refused without the device key.
    const far = { remoteAddress: "100.64.1.2", headers: { host: "100.64.1.1:7420" } };
    const refused = await app.inject({ url: `/api/media/${first.id}/proxy`, ...far });
    assert.ok(refused.statusCode === 401 || refused.statusCode === 403, `phone without a key: ${refused.statusCode}`);
  } finally {
    media.runner = undefined;
    await server.app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  }
});
