import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readSocialVideo, socialVideoUrl, type SocialVideoDeps } from "./social-video.js";
import { tripFromLink, tripFromLinkText } from "./trip-from-link.js";

const URL_ = "https://www.tiktok.com/@a.b/video/123";

/** A fake yt-dlp: the post's details, then subtitle or media files written where it was told to. */
function fake(o: { subs?: string; media?: boolean; details?: string; fail?: string; speech?: string } = {}) {
  const calls: string[][] = [];
  let dir = "";
  const deps: SocialVideoDeps = {
    ytDlp: async () => "yt-dlp",
    hear: async () => {
      if (o.speech === undefined) throw new Error("no speech engine");
      return o.speech;
    },
    run: async (_file, args) => {
      calls.push(args);
      dir = dirname(args[args.indexOf("-o") + 1]!);
      if (o.fail) throw Object.assign(new Error("failed"), { stderr: o.fail });
      if (args.includes("--print")) return { stdout: o.details ?? JSON.stringify({ title: "Three spots", description: "Cafe Uno in Rome" }) };
      if (args.includes("--write-subs")) {
        if (o.subs) await writeFile(join(dir, "source.eng-US.vtt"), o.subs);
      } else if (o.media !== false) await writeFile(join(dir, "source.mp4"), "x");
      return { stdout: "" };
    },
  };
  return { deps, calls, dir: () => dir };
}

test("socialVideoUrl: public short videos over https only, without the tracking query", () => {
  assert.equal(socialVideoUrl(`${URL_}?_t=abc`), URL_);
  assert.ok(socialVideoUrl("https://vm.tiktok.com/ZM1abc/"));
  assert.ok(socialVideoUrl("https://www.instagram.com/reel/C1_x-y/?igsh=1"));
  assert.ok(socialVideoUrl("https://youtube.com/shorts/abcdefghijk"));
  for (const u of ["http://www.tiktok.com/@a/video/1", "https://www.youtube.com/watch?v=abcdefghijk", "https://tiktok.com.evil.test/@a/video/1", "https://u@vm.tiktok.com/x", "https://vm.tiktok.com:8080/x", "nonsense"]) {
    assert.equal(socialVideoUrl(u), undefined, u);
  }
});

test("readSocialVideo: subtitles are read and no sound is downloaded; the temporary folder is deleted", async () => {
  const f = fake({ subs: "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nGo to the Pantheon\n" });
  const r = await readSocialVideo(URL_, f.deps);
  assert.equal(r.heard, true);
  assert.match(r.text, /Three spots\nCafe Uno in Rome\nSpoken in the video: .*Go to the Pantheon/);
  assert.equal(f.calls.length, 2);
  assert.ok(f.calls.every((a) => a.includes("default,-generic") && a.at(-2) === "--" && a.at(-1) === URL_));
  assert.equal(existsSync(f.dir()), false);
});

test("readSocialVideo: without subtitles the sound is transcribed; without speech only the post's text", async () => {
  const spoken = fake({ speech: "the Trevi fountain" });
  assert.match((await readSocialVideo(URL_, spoken.deps)).text, /Spoken in the video: the Trevi fountain/);
  const silent = await readSocialVideo(URL_, fake().deps);
  assert.deepEqual(silent, { text: "Three spots\nCafe Uno in Rome", heard: false });
});

test("readSocialVideo: a sign-in wall and a too long video say so", async () => {
  await assert.rejects(readSocialVideo(URL_, fake({ fail: "ERROR: login required" }).deps), /signed in/);
  await assert.rejects(readSocialVideo(URL_, fake({ details: "" }).deps), /ten minutes/);
});

test("tripFromLink: a short video goes to the video reader, never to the page fetch", async () => {
  const http = async () => {
    throw new Error("the page must not be fetched");
  };
  const asked: string[] = [];
  const r = await tripFromLink(`${URL_}?x=1`, {
    http,
    video: async (url) => {
      asked.push(url);
      return { text: "Cafe Uno in Rome", heard: false };
    },
    ask: () => async () => JSON.stringify({ places: [{ name: "Cafe Uno" }], dates: [], prices: [], order: [], summary: "" }),
  });
  assert.deepEqual(asked, [URL_]);
  assert.equal(r.kind, "video");
  assert.deepEqual(r.places, [{ name: "Cafe Uno" }]);
  assert.match(tripFromLinkText(r), /short video[\s\S]*speech .* could not be read/);
});
