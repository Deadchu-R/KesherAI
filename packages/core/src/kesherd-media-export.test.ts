/**
 * The export render, the encoder test and the benchmark in kesherd: the app's FFmpeg calls and files, and a lost reply
 * to a changing request is not a refusal (the app must not do the work a second time).
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttp, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import type { MediaGraph } from "@kesher/shared";
import { benchSource } from "./encoder-bench.js";
import { benchInKesherd, exportInKesherd, testEncodersInKesherd } from "./kesherd-media-export.js";
import { askKesherdChange, KesherdUnsure } from "./kesherd-start.js";
import { exportArgs, type ExportLook } from "./media-export.js";
import { ffmpegExec, ffmpegRunner } from "./media-prep.js";
import { lspRoutes } from "./routes/lsp.js";
import { EncoderPicker, encoderArgs, encodeWithFallback, type VideoEncoder } from "./video-encoder.js";
import { stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
const GRAPH: MediaGraph = { inputs: ["/a.mp4"], filter: "[0:v]null[v];[0:a]anull[a]", video: "[v]", audio: "[a]", duration: 10 };
const LOOK: ExportLook = { height: 720, fps: 30, quality: "medium" };

const services = (root: string, url: string) => ({ config: { kesherd: { enabled: true } }, paths: { root }, kesherd: { target: () => ({ url, token: TOKEN }) } }) as never;

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

/** A stand-in kesherd; `answer` returns the JSON of a 200, a status (with an error's text), or "cut" (the reply is lost). */
async function standIn(t: { after: (f: () => unknown) => void }, answer: (req: IncomingMessage) => object | number | [number, string] | "cut") {
  const seen: string[] = [];
  const server = createHttp((req: IncomingMessage, res: ServerResponse) => {
    req.resume().on("end", () => {
      seen.push(`${req.method} ${req.url!.split("?")[0]}`);
      const a = answer(req);
      if (a === "cut") return void req.socket.destroy();
      if (typeof a === "number") return void res.writeHead(a).end("{}");
      if (Array.isArray(a)) return void res.writeHead(a[0]).end(JSON.stringify({ error: a[1] }));
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(a));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => server.close(done)));
  return { s: services(tmpdir(), `http://127.0.0.1:${(server.address() as { port: number }).port}`), seen };
}

const render = (s: never) => exportInKesherd(s, GRAPH, join(tmpdir(), "o.mp4"), LOOK, "libx264", 10, () => undefined);

test("an export kesherd refused, or did not end with a file, is the app's", async (t) => {
  for (const refusal of [400, [429, "too many runs are at work"] as [number, string]]) assert.equal(await render((await standIn(t, () => refusal)).s), undefined);
  assert.equal(await render(services(tmpdir(), `http://127.0.0.1:${await freePort()}`)), undefined);
  for (const state of ["failed", "cancelled"]) assert.equal(await render((await standIn(t, (r) => (r.method === "POST" ? { run: 1 } : { state }))).s), undefined);
});

test("an export kesherd is busy with is not the app's", async (t) => {
  for (const status of [409, 429]) await assert.rejects(render((await standIn(t, () => status)).s), KesherdUnsure);
});

test("a lost reply during an export is an error, so the app does not write the same file", async (t) => {
  const start = await standIn(t, () => "cut");
  await assert.rejects(render(start.s), /did not say whether the media job started/);
  const follow = await standIn(t, (r) => (r.url === "/v1/runs" ? { run: 1 } : "cut"));
  await assert.rejects(render(follow.s), /stopped answering/);
  assert.equal(follow.seen.at(-1), "POST /v1/runs/cancel");
  // One lost follow is asked again, not given up.
  let asked = 0;
  const once = await standIn(t, (r) => (r.method === "POST" ? { run: 1 } : ++asked === 1 ? "cut" : { state: "done", export: { cardFailed: false, seconds: 2 } }));
  assert.deepEqual(await render(once.s), { cardFailed: false, seconds: 2 });
});

test("a lost reply to a C# server install starts no second install", async (t) => {
  const { s } = await standIn(t, () => "cut");
  const app = Fastify();
  app.decorate("websocketServer", undefined);
  lspRoutes(app, { ...(s as object), unity: {} } as never);
  t.after(() => app.close());
  const res = await app.inject({ method: "POST", url: "/api/lsp/csharp/install" });
  assert.equal(res.statusCode, 409);
  assert.match(res.json().error, /not known/);
  await assert.rejects(askKesherdChange("/api/engine-plugins/converted/revert", s, {}, { method: "POST", body: {} }), /not known/);
  assert.equal(await askKesherdChange("/x", (await standIn(t, () => 404)).s, {}, { method: "POST", body: {} }), undefined);
});

/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it, and on Windows: the fake FFmpeg is a shell script). */
const skip = !process.env.KESHERD_BIN || process.platform === "win32";

/** A stand-in FFmpeg: notes its arguments, lists two card encoders (nvenc fails), writes its last argument. */
const FAKE = `#!/bin/sh
[ "$1" = -version ] && exit 0
echo "$*" >> "$FAKE_LOG"
case "$*" in
  *-encoders*) printf ' V....D libx264  x\\n V....D h264_nvenc  y\\n V....D h264_qsv  z\\n'; exit 0 ;;
  *h264_nvenc*) echo "no card" >&2; exit 1 ;;
esac
printf 'out_time_us=5000000\\n'
for last; do :; done
[ "$last" = - ] || printf 'made' > "$last"
`;

test("the export, encoder test and benchmark in kesherd: the app's FFmpeg calls and files", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-export "));
  const app = join(dir, "app");
  const data = join(app, "kesherd");
  const bin = join(dir, "bin");
  const work = join(dir, "chat");
  await mkdir(data, { recursive: true });
  await mkdir(work);
  await mkdir(bin);
  await writeFile(join(app, "kesherd-roots.json"), JSON.stringify({ roots: [work] }));
  const fake = join(bin, "ffmpeg");
  await writeFile(fake, FAKE);
  await chmod(fake, 0o755);
  const source = join(work, "a film.mp4");
  await writeFile(source, "x");
  const theirs = join(dir, "kesherd.log");
  const ours = join(dir, "app.log");
  const port = await freePort();
  const env = { ...process.env, KESHERD_TOKEN: TOKEN, FAKE_LOG: theirs, PATH: `${bin}${delimiter}${process.env.PATH}` };
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port), "--data-dir", data], { env, stdio: "ignore" });
  const before = process.env.FAKE_LOG;
  process.env.FAKE_LOG = ours;
  t.after(async () => {
    await stopChild(child);
    if (before === undefined) delete process.env.FAKE_LOG;
    else process.env.FAKE_LOG = before;
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const s = services(app, url);
  const calls = (path: string) => readFile(path, "utf8").catch(() => "");
  const clear = () => Promise.all([rm(ours, { force: true }), rm(theirs, { force: true })]);
  const run = ffmpegRunner(fake);

  const sound: MediaGraph = { inputs: [source], filter: "[0:a]anull[a]", audio: "[a]", duration: 10 };
  const picture: MediaGraph = { ...GRAPH, inputs: [source] };
  for (const [graph, encoder] of [[picture, "libx264"], [picture, "h264_nvenc"], [sound, "libx264"]] as Array<[MediaGraph, VideoEncoder]>) {
    await clear();
    // The route's own naming: a sound-only edit is an .m4a.
    const out = join(work, `a film-edit.${graph.video ? "mp4" : "m4a"}`);
    const there = await exportInKesherd(s, graph, out, LOOK, encoder, 10, () => undefined);
    const made = await readFile(out, "utf8");
    await rm(out);
    const used = await encodeWithFallback(undefined, encoder, (e) => run.stream(exportArgs(graph, out, LOOK, e), () => undefined));
    assert.ok(there, encoder);
    assert.equal(made, await readFile(out, "utf8"));
    assert.equal(there.encoder, graph.video ? used : undefined);
    assert.equal(there.cardFailed, encoder !== used);
    assert.equal(await calls(theirs), await calls(ours), encoder);
    await rm(out);
  }

  await clear();
  assert.deepEqual(await testEncodersInKesherd(s), await new EncoderPicker(ffmpegExec(fake), process.platform).tried());
  assert.equal(await calls(theirs), await calls(ours));

  await clear();
  assert.equal(typeof (await benchInKesherd(s, "libx264", 5)), "number");
  const a = encoderArgs("libx264", 26);
  await ffmpegExec(fake)(["-hide_banner", "-loglevel", "error", ...a.input, ...benchSource(5), "-vf", `format=yuv420p${a.filter}`, ...a.codec, "-f", "null", "-"]);
  assert.equal(await calls(theirs), await calls(ours));
});
