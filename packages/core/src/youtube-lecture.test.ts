import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { vttText, youtubeId } from "./youtube-lecture.js";

test("a YouTube video's id from its links", () => {
  assert.equal(youtubeId("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30"), "dQw4w9WgXcQ");
  assert.equal(youtubeId("https://youtu.be/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.equal(youtubeId("https://www.youtube.com/shorts/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.equal(youtubeId("https://evil.example/watch?v=dQw4w9WgXcQ"), undefined);
});

test("captions become text with a minute mark about every 30 seconds, scrolling repeats dropped", () => {
  const vtt = `WEBVTT\nKind: captions\nLanguage: he\n\n00:00:01.000 --> 00:00:03.000\nהלב הוא משאבה\n\n00:00:03.000 --> 00:00:05.000\nהלב הוא משאבה עם ארבעה חללים\n\n00:00:40.000 --> 00:00:42.000\nעלייה ימנית`;
  assert.equal(vttText(vtt), "[0:01] הלב הוא משאבה עם ארבעה חללים\n[0:40] עלייה ימנית");
});

test("videos found by a search: ids checked, shorts and live streams left out", async () => {
  const { parseVideoSearch } = await import("./youtube-lecture.js");
  const out = [
    JSON.stringify({ id: "dQw4w9WgXcQ", title: "  חוסמי   בטא – הרצאה ", channel: "Dr. Levi", duration: 1820.4 }),
    JSON.stringify({ id: "short123456", title: "short", duration: 40 }),
    JSON.stringify({ id: "live1234567", title: "live", live_status: "is_live" }),
    JSON.stringify({ id: "bad", title: "bad id" }),
    "not json",
    JSON.stringify({ id: "dQw4w9WgXcQ", title: "again" }),
    JSON.stringify({ id: "abcdefghijk", title: "No duration", uploader: "U" }),
  ].join("\n");
  assert.deepEqual(parseVideoSearch(out), [
    { id: "dQw4w9WgXcQ", title: "חוסמי בטא – הרצאה", channel: "Dr. Levi", duration: 1820 },
    { id: "abcdefghijk", title: "No duration", channel: "U" },
  ]);
});

test("a search answer's null line is skipped, and a link that looks like an option is refused", async () => {
  const { parseVideoSearch, webLectureVideo } = await import("./youtube-lecture.js");
  assert.deepEqual(parseVideoSearch("null\n"), []);
  await assert.rejects(webLectureVideo("no-such-program", "--exec=x"), /Not an address/);
});

test("only a fetch's own temporary folder is removed", async () => {
  const { cleanYoutube } = await import("./youtube-lecture.js");
  const other = await mkdtemp(join(tmpdir(), "kesher-other-"));
  const own = await mkdtemp(join(tmpdir(), "kesher-yt-"));
  await cleanYoutube(other);
  await cleanYoutube(own);
  assert.equal(existsSync(other), true);
  assert.equal(existsSync(own), false);
  await rm(other, { recursive: true });
});

test("yt-dlp is downloaded under a side name, and a download that fails the check is not kept", async (t) => {
  const { ensureYtDlp } = await import("./youtube-lecture.js");
  const dir = await mkdtemp(join(tmpdir(), "kesher-ytdlp-"));
  t.mock.method(globalThis, "fetch", async () => new Response("no list"));
  let dest = "";
  const downloads = Object.assign(new EventEmitter(), {
    enqueue(job: { dest: string }) {
      dest = job.dest;
      writeFileSync(dest, "made-up program");
      setImmediate(() => downloads.emit("update", { id: "1", status: "done" }));
      return { id: "1" };
    },
  });
  const got = await ensureYtDlp({ dir, downloads: downloads as never }).catch((e: Error) => e.message);
  // A computer with yt-dlp on its PATH downloads nothing.
  if (got !== "yt-dlp") {
    assert.match(got, /fingerprint/);
    assert.match(basename(dest), /^new-yt-dlp/);
    assert.deepEqual(readdirSync(join(dir, "yt-dlp")), []);
  }
  await rm(dir, { recursive: true });
});
