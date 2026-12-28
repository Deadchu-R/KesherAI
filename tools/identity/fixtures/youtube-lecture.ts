/**
 * Golden cases for youtube_lecture.rs (SD3.4): youtube-lecture.ts. Made-up captions and answers only. The program
 * runner and the download wait are replaced, so no program starts and nothing is fetched.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { writeGolden } from "../golden.mjs";

const g = globalThis as unknown as { exec: (file: string, args: string[], opts: { timeout: number }) => Promise<{ stdout: string }> };
registerHooks({
  resolve(spec, context, next) {
    const mine = context.parentURL?.includes("youtube-lecture");
    if (mine && spec === "node:child_process") return { url: "data:text/javascript,export const execFile = Object.assign(() => {}, { [Symbol.for('nodejs.util.promisify.custom')]: (f, a, o) => globalThis.exec(f, a, o) });", shortCircuit: true };
    if (mine && spec === "./llamacpp.js") return { url: "data:text/javascript,export const waitForDownload = async () => {};", shortCircuit: true };
    return next(spec, context);
  },
});
const y = await import("../../../packages/core/src/youtube-lecture.js");

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const id = "abcdefghijk";
for (const link of [
  `https://www.youtube.com/watch?v=${id}`, ` https://youtu.be/${id}?t=3 `, `https://youtu.be/${id}/`, `https://m.youtube.com/shorts/${id}`, `https://youtube.com/live/${id}xyz`, `https://music.youtube.com/embed/${id}#x`,
  `https://youtube.com/v/${id}`, `https://youtube.com/watch?x=1&v=${id}&v=no`, `https://youtube.com/watch?v=&x=/shorts/${id}`, `https://youtube.com/shorts/${id}?v=`, `https://youtube.com/watch#?v=${id}`,
  `https://youtube.com/watch?v=abcde%66ghijk`, `https://youtube.com/watch?v=abc+efghijk`, `https://youtu.be/abc%64efghij`, `https://youtu.be//${id}`, `https://youtu.be/x/../${id}`,
  `https://www.youtu.be/${id}`, `https://www.youtu.be/watch?v=${id}`, `HTTPS://WWW.YouTube.COM/watch?v=${id}`, `https:youtube.com/watch?v=${id}`, `https:\\\\youtube.com\\watch?v=${id}`, `https://user:p@youtube.com:99/watch?v=${id}`,
  `https://youtube.com:99999/watch?v=${id}`, `https://youtube.com./watch?v=${id}`, `https://youtube.com.example.com/watch?v=${id}`, `https://example.com@youtube.com/watch?v=${id}`, `https://youtube.com@example.com/watch?v=${id}`,
  `https://you%74ube.com/watch?v=${id}`, `https://youtube.com\t/watch?v=${id}`, `ftp://youtu.be/${id}`, `foo://youtube.com/watch?v=${id}`, `foo://YouTube.com/watch?v=${id}`, `file://youtube.com/watch?v=${id}`, `youtube.com/watch?v=${id}`, `https://youtube.com/watch?v=short`, "", "not a link", `mailto:youtube.com`,
]) add("id", link, y.youtubeId(link));

const cue = (at: string, text: string) => `${at} --> 99:00.000 align:start\n${text}`;
const vtts = [
  "",
  "WEBVTT\nKind: captions\nLanguage: he\n\nNOTE x",
  ["WEBVTT", cue("00:00:01.000", "hello <c>there</c>"), cue("00:00:05.000", "hello there\nand &amp; &nbsp; more"), cue("00:00:09.000", "and &amp; &nbsp; more"), cue("00:00:12.000", "more"), cue("00:00:31.000", "12\nשלום  עולם"), cue("00:01:02.500", "next"), cue("01:00:05.000", "an hour"), cue("123:59:59.000", "long")].join("\n\n"),
  ["WEBVTT", "", "", `7\n${cue("00:03.000", "short form")}`, cue("00:45.000", "NOTE not this\nWEBVTT nor this\nbut this"), "no time here", cue("00:50.000", "   "), "1:00.000 --> 2:00.000\nbad"].join("\n\n"),
  `WEBVTT\r\n\r\n${cue("00:00:01.000", "crlf &amp;nbsp; <i\r\n>x</i>")}\r\n\r\n\r\n${cue("00:00:02.000", "crlf &nbsp; x and")}`,
];
for (const v of vtts) add("vtt", v, y.vttText(v));

const video = (over: object) => JSON.stringify({ id, title: "A  lecture\n on  x ", ...over });
const searches = [
  [video({}), video({}), "not json", "7", "[]", '"s"', video({ id: "bbbbbbbbbbb", channel: "  Chan  nel ", duration: 90.5 }), video({ id: "ccccccccccc", duration: 89 }), video({ id: "ddddddddddd", live_status: "is_live" }), video({ id: "eeeeeeeeeee", title: "  " }), video({ id: "fffffffffff", title: null, channel: null, uploader: "Up" }), video({ id: "ggggggggggg", title: 5, channel: "", uploader: "Up", duration: "200" }), video({ id: "hhhhhhhhhhh", duration: 0 }), video({ id: "iiiiiiiiiii", duration: null, title: "t".repeat(250), channel: "c".repeat(150) }), video({ id: "bad" }), video({ id: 5 }), ""].join("\n"),
  ["null", video({}), " null "].join("\n"),
];
for (const s of searches) add("search-parse", s, y.parseVideoSearch(s));

type Ran = { fail?: boolean; stdout?: string; files?: Array<[string, string]> };
let answers: Ran[] = [];
let calls: unknown[] = [];
let folder = "";
const hide = (s: string) => (folder ? s.split(folder).join("<tmp>") : s).split("\\").join("/");
g.exec = async (file, args, opts) => {
  const at = args.indexOf("-o");
  if (at >= 0) folder = dirname(args[at + 1]!);
  calls.push({ file: hide(file), args: args.map(hide), timeout: opts.timeout });
  const a = answers.shift() ?? { fail: true };
  for (const [name, text] of a.files ?? []) writeFileSync(join(folder, name), text);
  if (a.fail) throw new Error("failed");
  return { stdout: a.stdout ?? "" };
};
const caption = (text: string) => `WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n${text}\n`;
const long = `first\n\n  ${"T".repeat(200)}  \n\n`;
const lectures: Array<{ prefer: string[] | null; answers: Ran[] }> = [
  { prefer: null, answers: [{ stdout: long, files: [["a.en.vtt", caption("english")], ["a.he-orig.vtt", caption("orig")], ["a.he.vtt", caption("hebrew")], ["a.iw.vtt", caption("iw")]] }] },
  { prefer: ["en", "he"], answers: [{ stdout: "", files: [["a.fr.vtt", caption("french")], ["a.en-US.vtt", caption("us")], ["a.en-orig.vtt", caption("o")]] }] },
  { prefer: null, answers: [{ stdout: "T\n", files: [["a.de.vtt", caption("auf")], ["a.ar.vtt", caption("ar")]] }] },
  { prefer: null, answers: [{ stdout: "T", files: [["a.he.vtt", "WEBVTT\n"]] }, { files: [["audio.m4a", "x"]] }] },
  { prefer: null, answers: [{ stdout: "T" }, {}] },
  { prefer: null, answers: [{ fail: true, files: [["part", "x"]] }] },
  { prefer: null, answers: [{ stdout: "T" }, { fail: true }] },
];
for (const l of lectures) {
  answers = structuredClone(l.answers);
  calls = [];
  folder = "";
  let out: unknown;
  try {
    const r = await y.youtubeLecture("yt-dlp", id, l.prefer ?? undefined);
    out = { title: r.title, text: r.text ?? null, media: r.audio ? basename(r.audio) : null };
    await y.cleanYoutube(r.tmp);
  } catch {
    out = "failed";
  }
  add("lecture", l, { calls, out, left: existsSync(folder) });
}
const webs: Array<{ url: string; cookies: string | null; answers: Ran[] }> = [
  { url: "https://example.com/v", cookies: "/example/cookies.txt", answers: [{ stdout: "Talk\n", files: [["video.mp4", "v"], ["video.en.vtt", caption("en")], ["video.iw.vtt", caption("iw")]] }] },
  { url: "https://example.com/v", cookies: null, answers: [{ stdout: "", files: [["video.webm", "v"], ["video.en.vtt", "WEBVTT\n"]] }] },
  { url: "https://example.com/v", cookies: "", answers: [{ stdout: "x", files: [["video.f1.mp4", "v"]] }] },
  { url: "https://example.com/v", cookies: null, answers: [{ fail: true, files: [["video.mp4.part", "x"]] }] },
  { url: "--exec=x", cookies: null, answers: [] },
];
for (const w of webs) {
  answers = structuredClone(w.answers);
  calls = [];
  folder = "";
  let out: unknown;
  try {
    const r = await y.webLectureVideo("yt-dlp", w.url, w.cookies ?? undefined);
    out = { title: r.title, text: r.text ?? null, media: r.video ? basename(r.video) : null };
    await y.cleanYoutube(r.tmp);
  } catch {
    out = "failed";
  }
  add("web", w, { calls, out, left: existsSync(folder) });
}
for (const [query, n] of [["a", 6], [" -- --flag\r\nwords ", 6], ["-x", 6], ["q".repeat(200), 1], ["two words", 20], ["ab", 0]] as const) {
  answers = [{ stdout: searches[0]! }];
  calls = [];
  folder = "";
  add("search", [query, n], { found: await y.youtubeSearch("yt-dlp", query, n), calls });
}

// Getting yt-dlp: on the path, kept, or downloaded and checked. The folder is written as "<dir>".
type Get = { platform: string; kept: string | null; answers: boolean[]; sums: string | null };
const program_ = "made-up program";
const sum = createHash("sha256").update(program_).digest("hex");
const listed = (name: string, hash = sum) => `${"0".repeat(64)}  other\n${hash.toUpperCase()}  ${name}\n`;
const gets: Get[] = [
  { platform: "linux", kept: null, answers: [true], sums: null },
  { platform: "freebsd", kept: null, answers: [false], sums: null },
  { platform: "linux", kept: "old", answers: [false, true], sums: null },
  { platform: "linux", kept: null, answers: [false, true], sums: listed("yt-dlp_linux") },
  { platform: "darwin", kept: null, answers: [false, true], sums: listed("yt-dlp_macos") },
  { platform: "win32", kept: null, answers: [false, true], sums: listed("yt-dlp.exe") },
  { platform: "linux", kept: null, answers: [false], sums: listed("yt-dlp_linux", "1".repeat(64)) },
  { platform: "linux", kept: null, answers: [false], sums: listed("yt-dlp.exe") },
  { platform: "linux", kept: null, answers: [false], sums: null },
  { platform: "linux", kept: null, answers: [false, false], sums: listed("yt-dlp_linux") },
  { platform: "linux", kept: "old", answers: [false, false, true], sums: listed("yt-dlp_linux") },
];
const real = process.platform;
const realFetch = globalThis.fetch;
for (const s of gets) {
  const dir = mkdtempSync(join(tmpdir(), "ytdlp-"));
  const exe = join(dir, "yt-dlp", s.platform === "win32" ? "yt-dlp.exe" : "yt-dlp");
  if (s.kept) {
    mkdirSync(join(dir, "yt-dlp"), { recursive: true });
    writeFileSync(exe, s.kept);
  }
  const works = [...s.answers];
  const did: string[] = [];
  const short = (p: string) => p.split(dir).join("<dir>").split("\\").join("/");
  g.exec = async (file) => {
    did.push(`run ${short(file)}`);
    if (!works.shift()) throw new Error("no");
    return { stdout: "1" };
  };
  globalThis.fetch = (async (url: string) => {
    did.push(`fetch ${url}`);
    return { ok: s.sums !== null, text: async () => s.sums };
  }) as never;
  Object.defineProperty(process, "platform", { value: s.platform });
  const downloads = {
    enqueue: (job: { url: string; dest: string; label: string }) => {
      did.push(`download ${job.url} ${short(job.dest)} ${job.label}`);
      writeFileSync(job.dest, program_);
      return { id: "1" };
    },
  };
  let out: string;
  try {
    out = short(await y.ensureYtDlp({ dir, downloads: downloads as never }));
  } catch (e) {
    out = (e as Error).message;
  }
  add("get", s, { did, out, kept: existsSync(exe) ? readFileSync(exe, "utf8") : null });
  rmSync(dir, { recursive: true, force: true });
}
Object.defineProperty(process, "platform", { value: real });
globalThis.fetch = realFetch;
writeGolden("youtube-lecture", cases);
