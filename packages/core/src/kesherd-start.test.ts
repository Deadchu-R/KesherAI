/**
 * A run that writes files or uses the graphics card is done by the app too only when kesherd surely started none: a
 * lost or unreadable reply, and a "busy", are errors.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { ExternalUnsure } from "@kesher/downloads";
import { KesherConfigSchema } from "./config.js";
import { benchWithKesherd, LostBench } from "./kesherd-bench.js";
import { kesherdDownloader } from "./kesherd-download.js";
import { engineRunInKesherd } from "./kesherd-engines.js";
import { benchInKesherd, exportInKesherd, testEncodersInKesherd } from "./kesherd-media-export.js";
import { prepareInKesherd } from "./kesherd-media-prep.js";
import { deleteInKesherd, KesherdModelsMove } from "./kesherd-models.js";
import { partSegInKesherd } from "./kesherd-part-seg.js";
import { scanComputerInKesherd } from "./kesherd-runs.js";
import { KesherdVoice } from "./kesherd-voice.js";

type Reply = (res: ServerResponse) => void;

const answer = (status: number, body: unknown): Reply => (res) => void res.writeHead(status).end(JSON.stringify(body));
const drop: Reply = (res) => void res.socket?.destroy();
/** Starts whose end nobody knows: the app must not do the work too. */
const lost: Array<[string, Reply]> = [
  ["the connection drops", drop],
  ["no run number", answer(200, {})],
  ["a server error", answer(500, {})],
];
const refusal = answer(400, { error: "no" });
const tooMany = answer(429, { error: "too many runs are at work" });

/** A kesherd that answers a start with `start` and every follow with `follow`. */
async function kesherd(t: TestContext, start: Reply, follow: Reply = drop) {
  const root = await mkdtemp(join(tmpdir(), "kesherd-start-"));
  let starts = 0;
  const server = createServer((req, res) => {
    req.resume().on("end", () => {
      if (req.method === "POST" && req.url === "/v1/runs") return void (starts++, start(res));
      if (req.method === "POST") return void res.end("{}");
      follow(res);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
  });
  const own: string[] = [];
  const s = {
    config: { ...KesherConfigSchema.parse({ kesherd: { enabled: true } }), engines: { llamaServerPath: "/e/llama-server" } },
    paths: { root },
    kesherd: { target: () => ({ url, token: "t".repeat(32) }) },
    engine: { status: () => ({ binaryPath: "/e/llama-server" }), bench: async () => (own.push("bench"), "own") },
  } as never;
  return { s, root, own, starts: () => starts };
}

/** Every caller: what it must reject with when kesherd may be at work, and what it answers when nothing started. */
const callers: Array<{ name: string; run: (s: never, root: string) => Promise<unknown>; left: unknown }> = [
  { name: "models-delete", run: (s) => deleteInKesherd(s, "/m.gguf"), left: undefined },
  { name: "part-seg", run: (s) => partSegInKesherd(s)("w1", new AbortController().signal), left: undefined },
  { name: "whisper", run: (s) => new KesherdVoice(() => s).whisper(Buffer.from("RIFF"), ".wav", { model: "small", mode: "text" }), left: undefined },
  { name: "voice-say", run: (s) => new KesherdVoice(() => s).say({ voice: "me", text: "hi", lang: "he", parts: ["hi"], pauses: [0] }), left: undefined },
  { name: "system-voice", run: (s, root) => new KesherdVoice(() => s).systemVoice("hi", join(root, "a")), left: undefined },
  { name: "voice-install", run: (s) => new KesherdVoice(() => s).install(), left: false },
  { name: "chat-train", run: (s) => new KesherdVoice(() => s).train({ name: "n", dataset: "d", base: "b" }), left: "not-started" },
  { name: "calibrate-bench", run: (s) => benchWithKesherd(s, "/m.gguf", "f16", [0]), left: "own" },
  { name: "godot-script", run: (s) => engineRunInKesherd(s, { kind: "godot-script", project: "/p" }, 1000), left: undefined },
  { name: "download", run: (s, root) => kesherdDownloader(() => s)({ url: "https://huggingface.co/a/b/resolve/main/m.gguf", dest: join(root, "models", "m.gguf") }, { signal: new AbortController().signal, limited: () => false, progress: () => undefined }), left: false },
  { name: "media-prep", run: (s) => prepareInKesherd(s, "/v.mp4", "id", { encoder: "libx264" }, () => undefined), left: undefined },
  { name: "media-export", run: (s) => exportInKesherd(s, { inputs: [], filter: "", duration: 1 } as never, "/o/a.mp4", {} as never, "libx264", 1, () => undefined), left: undefined },
  { name: "encoder-test", run: (s) => testEncodersInKesherd(s), left: undefined },
  { name: "encoder-bench", run: (s) => benchInKesherd(s, "libx264", 3), left: undefined },
];

test("a lost start reply is an error for every run that writes files or uses the card", async (t) => {
  for (const [what, reply] of lost) {
    for (const c of callers) {
      const k = await kesherd(t, reply);
      await assert.rejects(c.run(k.s, k.root), `${c.name}: ${what}`);
      assert.equal(k.starts(), 1, `${c.name}: ${what}`);
      assert.deepEqual(k.own, [], `${c.name}: ${what}`);
    }
  }
});

test("a refusal, and a full run table, leave the work to the app", async (t) => {
  for (const reply of [refusal, tooMany, answer(503, { error: "not set up" })]) {
    for (const c of callers) {
      const k = await kesherd(t, reply);
      assert.deepEqual(await c.run(k.s, k.root), c.left, c.name);
    }
  }
});

test("work already at work in kesherd is not started a second time", async (t) => {
  for (const [status, error] of [
    [409, "a split is already at work"],
    [409, "the voice engine is busy"],
    [409, "a training is already at work"],
    [429, "a measurement is already at work"],
    [429, "a media job is at work"],
    [429, "a media prep is at work"],
  ] as Array<[number, string]>) {
    for (const c of callers) {
      const k = await kesherd(t, answer(status, { error }));
      // An engine run answers a failed run.
      if (c.name === "godot-script") assert.equal(((await c.run(k.s, k.root)) as { code: number }).code, 1);
      else await assert.rejects(c.run(k.s, k.root), /kesherd/, `${c.name}: ${error}`);
      assert.deepEqual(k.own, [], `${c.name}: ${error}`);
    }
  }
});

test("a started run that can no longer be followed is an error", async (t) => {
  // A started engine run answers a lost one as a failed run (kesherd-engines.ts).
  for (const c of callers.filter((x) => x.name !== "godot-script")) {
    const k = await kesherd(t, answer(200, { run: 1 }), answer(404, {}));
    await assert.rejects(c.run(k.s, k.root), c.name);
    assert.deepEqual(k.own, [], c.name);
  }
});

test("a download kesherd may still be writing is not fetched here; one it ended is", async (t) => {
  const download = callers.find((c) => c.name === "download")!;
  const still = await kesherd(t, answer(200, { run: 1 }), answer(404, {}));
  await assert.rejects(download.run(still.s, still.root), ExternalUnsure);
  const failed = await kesherd(t, answer(200, { run: 1 }), answer(200, { state: "failed" }));
  assert.equal(await download.run(failed.s, failed.root), false);
});

test("the models move: a lost start is shown, and the app moves nothing", async (t) => {
  const move = async (k: Awaited<ReturnType<typeof kesherd>>) => {
    const from = join(k.root, "old");
    await mkdir(from);
    await writeFile(join(from, "m.gguf"), "12");
    const mover = new KesherdModelsMove();
    mover.services = k.s;
    mover.start(from, join(k.root, "models"));
    await mover.idle();
    assert.ok(await stat(join(from, "m.gguf")), "the app touched nothing");
    return mover.status();
  };
  for (const [what, reply] of lost) {
    const status = await move(await kesherd(t, reply));
    assert.equal(status.running, false, what);
    assert.match(String(status.error), /kesherd/, what);
  }
});

test("calibration: a lost start is a lost run, not measured again with other depths", async (t) => {
  const k = await kesherd(t, drop);
  await assert.rejects(benchWithKesherd(k.s, "/m.gguf", "f16", [0]), LostBench);
});

test("a read-only scan is still the app's after a lost reply", async (t) => {
  const k = await kesherd(t, drop);
  assert.equal(await scanComputerInKesherd(k.s, join(k.root, "home"), {}), undefined);
});
