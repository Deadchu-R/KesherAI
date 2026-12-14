import assert from "node:assert/strict";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { runSocialMediaWorker, type SocialMediaWorkerOptions } from "./social-media-worker.js";

const urls = [
  "https://www.tiktok.com/@example/video/1234567890",
  "https://www.instagram.com/reel/example/",
  "https://www.youtube.com/shorts/abcdefghijk",
];

for (const url of urls) {
  test(`downloads and samples ${new URL(url).hostname} short videos`, async () => {
    const calls: string[] = [];
    let workDir = "";
    const run: NonNullable<SocialMediaWorkerOptions["run"]> = async (file, args, { cwd }) => {
      workDir = cwd;
      calls.push(file);
      if (file === "yt-dlp") {
        assert.deepEqual(args.slice(-2), ["--", url]);
        assert.ok(args.includes("--ignore-config"));
        if (args.includes("--skip-download")) {
          await writeFile(join(cwd, "source.en.vtt"), "WEBVTT\r\n\r\n00:00:01.500 --> 00:00:03.000 align:start\r\n<c>Visit the museum</c>\r\n");
          return { stdout: "" };
        }
        assert.ok(args.includes("--no-playlist"));
        assert.ok(!args.includes("--ffmpeg-location"));
        await writeFile(join(cwd, "source.mp4"), "test video");
        return { stdout: JSON.stringify({ id: "example", title: "A short", duration: 30, uploader: "Example Channel" }) };
      }
      assert.ok(args.includes("source.mp4"));
      if (args.at(-1) === "audio.wav") {
        assert.ok(args.includes("pcm_s16le"));
        assert.ok(args.includes("16000"));
        await writeFile(join(cwd, "audio.wav"), "RIFF....WAVE");
      } else {
        assert.equal(args.at(-1), "frame-%02d.jpg");
        assert.ok(args.includes("-frames:v"));
        await writeFile(join(cwd, "frame-02.jpg"), "second");
        await writeFile(join(cwd, "frame-01.jpg"), "first");
      }
      return { stdout: "" };
    };

    const result = await runSocialMediaWorker(`${url}?tracking=1#preview`, { run });
    assert.ok(result.ok);
    assert.equal(result.metadata.title, "A short");
    assert.deepEqual(result.captions, [{ language: "en", cues: [{ startMs: 1500, endMs: 3000, text: "Visit the museum" }] }]);
    assert.equal(result.audioWav.toString(), "RIFF....WAVE");
    assert.deepEqual(result.keyframes.map((frame) => frame.toString()), ["first", "second"]);
    assert.deepEqual(calls, ["yt-dlp", "ffmpeg", "ffmpeg", "yt-dlp"]);
    await assert.rejects(stat(workDir), { code: "ENOENT" });
  });
}

test("recognizes platform auth errors and keeps unrelated downloader errors distinct", async () => {
  const failures = [
    "Your IP address is blocked from accessing this post. Login required.",
    "Requested content is not available, rate-limit reached or login required.",
    "Sign in to confirm you’re not a bot. Use --cookies-from-browser.",
  ];
  for (const [index, url] of urls.entries()) {
    let workDir = "";
    const result = await runSocialMediaWorker(url, { run: (_file, _args, { cwd }) => {
      workDir = cwd;
      return Promise.reject(Object.assign(new Error("Download failed"), { stderr: failures[index] }));
    } });
    assert.deepEqual(result, { ok: false, code: "AUTH_REQUIRED" });
    await assert.rejects(stat(workDir), { code: "ENOENT" });
  }

  const error = Object.assign(new Error("Download failed"), { stderr: "HTTP Error 503: Service Unavailable" });
  await assert.rejects(runSocialMediaWorker(urls[0]!, { run: () => Promise.reject(error) }), error);
});

test("returns media when captions are throttled and duration is unavailable", async () => {
  const result = await runSocialMediaWorker(urls[1]!, { run: async (_file, args, { cwd }) => {
    if (args.includes("--skip-download")) throw new Error("HTTP Error 429");
    if (args.includes("--print")) {
      await writeFile(join(cwd, "source.mp4"), "test video");
      return { stdout: JSON.stringify({ id: "example", title: "A short" }) };
    }
    const output = args.at(-1) === "audio.wav" ? "audio.wav" : "frame-01.jpg";
    await writeFile(join(cwd, output), "media output");
    return { stdout: "" };
  } });
  assert.ok(result.ok);
  assert.equal(result.metadata.duration, null);
  assert.deepEqual(result.captions, []);
  assert.equal(result.keyframes.length, 1);
});

test("uses original-language automatic captions when no authored captions are available", async () => {
  const result = await runSocialMediaWorker(urls[2]!, { run: async (_file, args, { cwd }) => {
    if (args.includes("--write-auto-subs")) {
      assert.ok(args.includes(".*-orig,en,he,iw"));
      await writeFile(join(cwd, "source.ja-orig.srt"), "1\n00:00:02,100 --> 00:00:04,000\nMuseum\n");
    } else if (!args.includes("--write-subs")) {
      const output = args.includes("--print") ? "source.webm" : args.at(-1) === "audio.wav" ? "audio.wav" : "frame-01.jpg";
      await writeFile(join(cwd, output), "media output");
    }
    return { stdout: JSON.stringify({ id: "example", title: "A short", duration: 10 }) };
  } });
  assert.ok(result.ok);
  assert.deepEqual(result.captions, [{ language: "ja-orig", cues: [{ startMs: 2100, endMs: 4000, text: "Museum" }] }]);
});

test("rejects unsupported and already-cancelled inputs before launching a child", async () => {
  const run = () => assert.fail("No process should start");
  for (const url of ["https://www.youtube.com/playlist?list=example", "https://www.tiktok.com.example.com/@example/video/123", "http://www.instagram.com/reel/example/", "https://www.youtube.com:444/shorts/abcdefghijk"]) {
    await assert.rejects(runSocialMediaWorker(url, { run }), /Expected a public/);
  }
  await assert.rejects(runSocialMediaWorker(urls[0]!, { run, signal: AbortSignal.abort() }), { name: "AbortError" });
});
