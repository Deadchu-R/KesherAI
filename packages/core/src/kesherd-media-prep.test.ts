/** The identity check of the media prep in kesherd: the same FFmpeg calls and the same files as `prepare`. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { prepareInKesherd } from "./kesherd-media-prep.js";
import { ffmpegRunner, mediaKey, prepare, type PrepStatus } from "./media-prep.js";
import type { VideoEncoder } from "./video-encoder.js";
import { stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it, and on Windows: the fake FFmpeg is a shell script). */
const skip = !process.env.KESHERD_BIN || process.platform === "win32";

/** A stand-in FFmpeg: notes its arguments, reports by the input's name, writes its last argument; the card encoder fails. */
const FAKE = `#!/bin/sh
[ "$1" = -version ] && exit 0
echo "$*" >> "$FAKE_LOG"
if [ "$#" = 5 ]; then
  echo "Input #0, mov,mp4, from 'x':" >&2
  case "$5" in
    *sound*) printf '  Duration: 00:00:03.00, start: 0\\n  Stream #0:0: Audio: aac\\n' >&2 ;;
    *list*) printf "Input #0, hls, from 'x':\\n  Duration: 00:00:03.00\\n  Stream #0:0: Audio: aac\\n" >&2 ;;
    *) printf '  Duration: 01:02:03.40, start: 0\\n  Stream #0:0: Video: h264 (avc1 / 0x31637661), yuv420p, 1919x1080, 29.97 fps, 30 tbr\\n  Stream #0:1: Audio: aac\\n' >&2 ;;
  esac
  exit 1
fi
case "$*" in *h264_nvenc*) echo "no card" >&2; exit 1 ;; esac
for last; do :; done
if [ "$last" = - ]; then
  i=0
  while [ $i -lt 700 ]; do printf '\\000\\200\\377\\177\\001\\002'; i=$((i+1)); done
  printf 'x'
else
  printf 'made %s' "$\{last##*-}" > "$last"
fi
`;

/** A prep folder's files, without what differs by design: the step times. */
async function files(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const name of (await readdir(dir)).sort()) {
    const text = (await readFile(join(dir, name))).toString("base64");
    out[name] = name === "status.json" ? (await readFile(join(dir, name), "utf8")).replace(/"seconds":\{[^}]*\}/, '"seconds":{}') : text;
  }
  return out;
}

test("the media prep in kesherd: the app's FFmpeg calls and files", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-prep "));
  const app = join(dir, "app");
  const data = join(app, "kesherd");
  const bin = join(dir, "bin");
  // A chat's folder: the only one the roots file names.
  const work = join(dir, "chat");
  await mkdir(data, { recursive: true });
  await mkdir(work);
  await writeFile(join(app, "kesherd-roots.json"), JSON.stringify({ roots: [work] }));
  await mkdir(bin);
  const fake = join(bin, "ffmpeg");
  await writeFile(fake, FAKE);
  await chmod(fake, 0o755);
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const theirs = join(dir, "kesherd.log");
  const ours = join(dir, "app.log");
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
  const s = { config: { kesherd: { enabled: true } }, paths: { root: app }, kesherd: { target: () => ({ url, token: TOKEN }) } } as never;
  const nothing = (): void => undefined;
  const log = async (path: string) => (await readFile(path, "utf8").catch(() => "")).replace(/\S*\/\.(tmp|kd-\d+)-/g, "TMP-").replace(/\S*\/(prep-here|media-prep\/[a-f0-9]{40})\//g, "DIR/");

  for (const [name, encoder] of [["a film.mp4", "libx264"], ["card.mp4", "h264_nvenc"], ["sound.m4a", "libx264"]] as Array<[string, VideoEncoder]>) {
    const source = join(work, name);
    await writeFile(source, `the file ${name}`);
    const id = await mediaKey(source);
    await rm(ours, { force: true });
    await rm(theirs, { force: true });
    const broken: VideoEncoder[] = [];
    const picker = { markBroken: (e: VideoEncoder) => void broken.push(e) } as never;
    const there = await prepareInKesherd(s, source, id, { encoder, picker }, nothing);
    const here = await prepare(ffmpegRunner(fake), source, join(dir, id, "prep-here"), id, nothing, { encoder });
    assert.ok(there, name);
    const plain = (st: PrepStatus) => JSON.stringify({ ...st, seconds: Object.keys(st.seconds ?? {}) });
    assert.equal(plain(there), plain(here), name);
    assert.deepEqual(await files(join(app, "media-prep", id)), await files(join(dir, id, "prep-here")), name);
    assert.equal(await log(theirs), await log(ours), name);
    assert.deepEqual(broken, encoder === "h264_nvenc" ? [encoder] : [], name);
  }

  // Files outside the allowed folders, and a playlist: the app preps those itself.
  for (const source of [join(app, "outside.mp4"), join(data, "inside.mp4"), join(dir, "elsewhere.mp4"), join(work, "list.mp4")]) {
    await writeFile(source, "x");
    assert.equal(await prepareInKesherd(s, source, await mediaKey(source), { encoder: "libx264" }, nothing), undefined, source);
  }
});
