import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ffInput, FF_PROTOCOLS } from "./ffmpeg-input.js";
import { frameArgs, rangeAudioArgs } from "./media-range.js";
import { audioProxyArgs, pcmArgs } from "./media-prep.js";

test("ffInput: input options first, then the whitelist right before -i", () => {
  assert.deepEqual(ffInput("a.mp4"), ["-protocol_whitelist", FF_PROTOCOLS, "-i", "a.mp4"]);
  assert.deepEqual(ffInput("a.mp4", ["-ss", "3"]), ["-ss", "3", "-protocol_whitelist", "file,pipe", "-i", "a.mp4"]);
});

test("every media input we build carries the whitelist before its -i", () => {
  for (const a of [frameArgs("in.mp4", 1, "o.jpg"), rangeAudioArgs("in.mp4", { start: 1, end: 2 }, "o.wav"), audioProxyArgs("in.mp4", "o.m4a"), pcmArgs("in.mp4")]) {
    const i = a.indexOf("-i");
    assert.deepEqual(a.slice(i - 2, i), ["-protocol_whitelist", "file,pipe"]);
  }
});

const ffmpeg = spawnSync("ffmpeg", ["-version"], { windowsHide: true }).status === 0;

test("a fake playlist that points at the network is refused, not fetched", { skip: !ffmpeg && "no ffmpeg on this machine" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-ffin-"));
  const list = join(dir, "video.m3u8");
  await writeFile(list, "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nhttp://127.0.0.1:9/x.ts\n#EXT-X-ENDLIST\n");
  const r = spawnSync("ffmpeg", ["-hide_banner", ...ffInput(list), "-f", "null", "-"], { encoding: "utf8", timeout: 20_000, windowsHide: true });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not on whitelist/i);
});
