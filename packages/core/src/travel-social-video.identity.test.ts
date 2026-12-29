/**
 * What apps/kesherd/crates/kesher-core/src/travel_social_video.rs must answer: made-up links and posts, and a fake yt-dlp.
 * `socialVideoReader` only binds the real yt-dlp and speech engine to `readSocialVideo`, so it starts programs and has no
 * case here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readSocialVideo, socialVideoUrl, type SocialVideoDeps } from "./travel/social-video.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const URL_ = "https://www.tiktok.com/@a.b/video/123";

const LINKS = [
  `${URL_}?_t=abc`, `${URL_}/#part`, "https://vm.tiktok.com/ZM1abc/", "https://vt.tiktok.com/Zx-_9", "https://m.tiktok.com/t/ZTabc/",
  "https://tiktok.com/@a_b-c.d/video/7/", "https://www.instagram.com/reel/C1_x-y/?igsh=1", "https://instagram.com/reels/abc",
  "https://youtube.com/shorts/abcdefghijk", "https://m.youtube.com/shorts/abc-_fghijk/", "https://www.youtube.com/shorts/abcdefghij",
  "  HTTPS://WWW.TikTok.COM/@a/video/1  ", "https:\\\\www.tiktok.com\\@a\\video\\1", "https:www.tiktok.com/@a/video/1", "https:////vm.tiktok.com/x",
  "https://www.tik\ttok.com/@a/vid\neo/1", "https://vm.tiktok.com:443/x", "https://vm.tiktok.com:0443/x", "https://vm.tiktok.com:/x", "https://@vm.tiktok.com/x",
  "https://:@vm.tiktok.com/x", "https://%76m.tiktok.com/x", "https://ｖm.tiktok。com/x", "https://vm.tiktok.com/a/../b", "https://vm.tiktok.com/%2e%2E/b",
  "https://vm.tiktok.com/x%41", "https://vm.tiktok.com/שלום", "https://www.instagram.com/reel/a b", "https://vm.tiktok.com./x",
  "http://www.tiktok.com/@a/video/1", "https://www.youtube.com/watch?v=abcdefghijk", "https://tiktok.com.evil.test/@a/video/1",
  "https://u@vm.tiktok.com/x", "https://:p@vm.tiktok.com/x", "https://vm.tiktok.com:8080/x", "https://vm.tiktok.com:99999/x",
  "https://vm.tiktok.com:4a3/x", "https://vm.tiktok.com/", "https://[::1]/x", "https://", "nonsense", "שלום", "", "   ",
];

interface Answer {
  stdout?: string;
  fail?: string;
  abort?: string;
  files?: [string, string][];
}

interface Input {
  answers: Answer[];
  speech?: string;
  noYtDlp?: string;
}

const POST: Answer = { stdout: `${JSON.stringify({ title: "Three spots", description: "Cafe Uno in Rome" })}\n` };
const VTT = "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nGo to the Pantheon\n";
const HEBREW = "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nלכו לפנתיאון\n\n00:00:40.000 --> 00:00:42.000\nואז לקפה\n";
const post = (p: unknown): Answer => ({ stdout: JSON.stringify(p) });
const subs = (text: string, name = "source.eng-US.vtt"): Answer => ({ files: [[name, text]] });
const media: Answer = { files: [["source.mp4", "x"]] };

const READS: Input[] = [
  { answers: [POST, subs(VTT)] },
  { answers: [POST, { files: [["source.he.vtt", HEBREW], ["source.en.vtt", VTT]] }] },
  { answers: [POST, { fail: "throttled", files: [["source.he.vtt", HEBREW]] }] },
  { answers: [POST, {}, media], speech: "  the Trevi fountain \n" },
  { answers: [POST, subs("WEBVTT\n"), media], speech: "מזרקת טרווי" },
  { answers: [POST, { fail: "throttled" }, { files: [["source.f1.part", "x"], ["source.webm", "x"], ["source.m4a", "x"]] }], speech: "two files" },
  { answers: [POST, {}, media] },
  { answers: [POST, {}, media], speech: "   " },
  { answers: [POST, {}, { files: [["source.part", "x"]] }], speech: "not heard" },
  { answers: [POST, {}, {}], speech: "not heard" },
  { answers: [POST, {}, { fail: "too big", files: [["source.mp4", "x"]] }], speech: "not heard" },
  { answers: [post({ title: " טיול ברומא ", description: "טיול ברומא" }), {}, {}] },
  { answers: [post({ title: "", description: "  " }), {}, {}] },
  { answers: [post({ title: null }), subs(VTT)] },
  { answers: [post({ description: "רק כיתוב" }), {}, {}] },
  { answers: [post(null), {}, {}] },
  { answers: [post("text"), {}, {}] },
  { answers: [post([1]), {}, {}] },
  { answers: [post({ title: 7 })] },
  { answers: [post({ title: "a", description: {} })] },
  { answers: [{ stdout: "not json" }] },
  { answers: [{ stdout: "" }] },
  { answers: [{ stdout: " \n " }] },
  { answers: [{ fail: "ERROR: login required" }] },
  { answers: [{ fail: "Sign in to confirm your age" }] },
  { answers: [{ fail: "LOG-IN IS REQUIRED" }] },
  { answers: [{ fail: "ERROR: Private video" }] },
  { answers: [{ fail: "ERROR: Use --cookies for this" }] },
  { answers: [{ fail: "WARNING: one\nERROR: שגיאה לא ידועה\n\n" }] },
  { answers: [{ fail: `first\n${"x".repeat(300)}` }] },
  { answers: [{ fail: "  \n " }] },
  { answers: [{ fail: "" }] },
  { answers: [{ fail: "login required", abort: "stopped" }] },
  { answers: [POST, { fail: "x", abort: "stopped" }] },
  { answers: [POST, {}, { fail: "x", abort: "stopped" }] },
  { answers: [{ ...POST, abort: "late" }, subs(VTT)] },
  { answers: [], noYtDlp: "There is no yt-dlp build for this computer." },
];

async function read(input: Input) {
  const calls: { file: string; args: string[]; timeout: number }[] = [];
  const heard: string[] = [];
  const stop = new AbortController();
  let dir = "";
  const hide = (s: string) => (dir ? s.split(dir).join("<tmp>").replace(/\\/g, "/") : s);
  const deps: SocialVideoDeps = {
    ytDlp: async () => {
      if (input.noYtDlp) throw new Error(input.noYtDlp);
      return "yt-dlp";
    },
    hear: async (file) => {
      heard.push(hide(file));
      if (input.speech === undefined) throw new Error("no speech engine");
      return input.speech;
    },
    run: async (file, args, options) => {
      dir = dirname(args[args.indexOf("-o") + 1]!);
      const answer = input.answers[calls.length] ?? {};
      calls.push({ file, args: args.map(hide), timeout: options.timeout });
      for (const [name, text] of answer.files ?? []) await writeFile(join(dir, name), text);
      if (answer.abort) stop.abort(new Error(answer.abort));
      if (answer.fail !== undefined) throw Object.assign(new Error("failed"), { stderr: answer.fail });
      return { stdout: answer.stdout ?? "" };
    },
  };
  let output: unknown;
  try {
    output = await readSocialVideo(URL_, deps, stop.signal);
  } catch (e) {
    // The runtime's own wording (bad JSON, a field that is not text) is not compared.
    output = e instanceof SyntaxError || e instanceof TypeError ? { threw: true } : { error: (e as Error).message };
  }
  return { output, calls, heard, left: !!dir && existsSync(dir) };
}

test("travel_social_video: the fixture is what the TypeScript answers", async () => {
  const cases: unknown[] = LINKS.map((input) => ({ kind: "url", input, output: socialVideoUrl(input) ?? null }));
  for (const input of READS) cases.push({ kind: "read", input, ...(await read(input)) });
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("travel_social_video", cases);
  assert.deepEqual(readGolden("travel_social_video").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
