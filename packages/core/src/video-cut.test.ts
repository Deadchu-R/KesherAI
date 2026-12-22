import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bidiLine, checkSegments, cutArgs, hasTransform, probeText, findScenes, sceneArgs, sceneTimes, silenceArgs, silenceRanges, soundArgs, srtOf } from "./video-cut.js";

test("the stretches to keep are checked and rounded", () => {
  assert.deepEqual(checkSegments([{ from: 0, to: 2.00049 }, { from: 5, to: 9 }]), [{ from: 0, to: 2 }, { from: 5, to: 9 }]);
  assert.throws(() => checkSegments([]), /1 to/);
  assert.throws(() => checkSegments([{ from: 3, to: 3.05 }]), /0.1 s/);
  assert.throws(() => checkSegments([{ from: -1, to: 2 }]), /start and an end/);
  assert.throws(() => checkSegments([{ from: "0; rm", to: 2 }]), /start and an end/);
});

test("FFmpeg keeps the stretches in order and joins them, with or without sound", () => {
  const a = cutArgs("in.mp4", "out.mp4", [{ from: 1, to: 2 }, { from: 4, to: 5.5 }], true);
  const g = a[a.indexOf("-filter_complex") + 1]!;
  assert.match(g, /\[0:v\]trim=start=1:end=2,setpts=PTS-STARTPTS\[v0\]/);
  assert.match(g, /\[v0\]\[a0\]\[v1\]\[a1\]concat=n=2:v=1:a=1\[v\]\[a\]$/);
  assert.equal(a.at(-1), "out.mp4");
  const b = cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 1 }], false);
  assert.ok(!b.join(" ").includes("[0:a]"));
  assert.ok(!b.includes("aac"));
});

test("captions become an SRT file; bad lines are left out", () => {
  assert.equal(srtOf([{ start: 0.5, end: 2, text: "שלום" }, { start: 3, end: 2, text: "x" }, { start: 61.25, end: 3725.5, text: "a --> b" }]), "1\n00:00:00,500 --> 00:00:02,000\n\u200Fשלום\u200F\n\n2\n00:01:01,250 --> 01:02:05,500\na → b\n");
  assert.equal(srtOf([]), undefined);
  assert.equal(srtOf("x"), undefined);
});

test("a new sound from the sound editor replaces the video's, cut at the same times", () => {
  const a = cutArgs("in.mp4", "out.mp4", [{ from: 1, to: 2 }], false, "new.wav");
  assert.deepEqual(a.filter((x, i) => a[i - 1] === "-i"), ["in.mp4", "new.wav"]);
  assert.equal(a.filter((x) => x === "-protocol_whitelist").length, 2);
  assert.match(a[a.indexOf("-filter_complex") + 1]!, /\[1:a\]atrim=start=1:end=2/);
  assert.ok(a.includes("aac"));
  assert.deepEqual(soundArgs("v.mp4", "s.wav").slice(-8), ["-vn", "-ac", "2", "-ar", "44100", "-c:a", "pcm_s16le", "s.wav"]);
});

test("shot changes: FFmpeg's scene score, and the times read from showinfo (too close or at the start are skipped)", () => {
  assert.ok(sceneArgs("in.mp4", 0.3).includes("select='gt(scene,0.30)',showinfo"));
  const log = "[Parsed_showinfo_1] n:0 pts:12 pts_time:0.1 \n[Parsed_showinfo_1] n:1 pts:300 pts_time:4.5 \n n:2 pts_time:4.8 \n n:3 pts_time:12.25 ";
  assert.deepEqual(sceneTimes(log), [4.5, 12.25]);
});

test("burned captions: the subtitles filter on the joined picture, only from a plainly named .srt", () => {
  const a = cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 1 }], true, undefined, ".kesher-burn-1.srt");
  assert.ok(a.join(" ").includes("[v]subtitles=filename=.kesher-burn-1.srt:"));
  assert.equal(a[a.indexOf("-map") + 1], "[vs]");
  assert.throws(() => cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 1 }], true, undefined, "C:\\x\\a b.srt"), /plain/);
});

test("a new shape: the middle of the picture at that ratio, before the captions; unknown shapes are refused", () => {
  const a = cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 1 }], true, undefined, ".kesher-burn-1.srt", "9:16").join(" ");
  assert.ok(a.includes("[v]crop='min(iw,ih*9/16)':'min(ih,iw*16/9)'"));
  assert.ok(a.includes("[vc]subtitles="));
  assert.throws(() => cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 1 }], true, undefined, undefined, "3:2;drawtext"), /Unknown shape/);
});

test("a music track: from where it starts, faded, ducked under the voice (side-chain), or alone on a silent video", async () => {
  const { cutArgs, musicGraph } = await import("./video-cut.js");
  const m = { file: "song.mp3", start: 2, volume: 0.6, fadeIn: 1, fadeOut: 2, duck: true };
  const a = cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 10 }], true, undefined, undefined, undefined, m);
  const g = a[a.indexOf("-filter_complex") + 1]!;
  assert.deepEqual(a.filter((x, i) => a[i - 1] === "-i"), ["in.mp4", "song.mp3"]);
  assert.match(g, /\[1:a\]atrim=0:8\.000,asetpts=PTS-STARTPTS,volume=0\.600,afade=t=in:d=1\.000,afade=t=out:st=6\.000:d=2\.000,adelay=2000\|2000/);
  assert.match(g, /sidechaincompress/);
  assert.equal(a[a.lastIndexOf("-map") + 1], "[am]");
  assert.doesNotMatch(musicGraph({ ...m, duck: false }, 1, 10, "[a]").graph, /sidechain/);
  assert.equal(musicGraph(m, 1, 10).out, "[mu]");
  // Odd numbers are kept in range (the page sends them).
  assert.match(musicGraph({ ...m, volume: 99, start: -5, fadeIn: 1e9 }, 1, 10).graph, /volume=1\.500,afade=t=in:d=5\.000/);
});

test("added clips: other videos and pictures are fitted into the opened video's frame, with silence where needed", () => {
  const args = cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 2 }, { from: 1, to: 3, src: 1 }, { from: 0, to: 4, src: 2 }], true, undefined, undefined, undefined, undefined, {
    clips: [{ file: "b.mp4", kind: "video", audio: false }, { file: "p.png", kind: "image", audio: false }],
    frame: { w: 1280, h: 720, fps: 30 },
  });
  const g = args[args.indexOf("-filter_complex") + 1]!;
  assert.ok(args.join(" ").includes("-protocol_whitelist file,pipe -i b.mp4 -loop 1 -framerate 30 -t 4.000 -protocol_whitelist file,pipe -i p.png"));
  assert.match(g, /\[1:v\]trim=start=1:end=3,setpts=PTS-STARTPTS,scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720/);
  assert.match(g, /\[2:v\]trim=start=0:end=4/);
  assert.match(g, /anullsrc=r=48000:cl=stereo,atrim=duration=2\.000\[a1\]/);
  assert.match(g, /\[0:a\]atrim=start=0:end=2,asetpts=PTS-STARTPTS,aformat=sample_rates=48000/);
  assert.match(g, /concat=n=3:v=1:a=1/);
});

test("segments may name an added clip only when it was sent", () => {
  assert.deepEqual(checkSegments([{ from: 0, to: 1, src: 1 }], 1), [{ from: 0, to: 1, src: 1 }]);
  assert.throws(() => checkSegments([{ from: 0, to: 1, src: 2 }], 1));
  assert.throws(() => checkSegments([{ from: 0, to: 1, src: 1 }]));
});

test("probeText reads FFmpeg's report", () => {
  const t = "  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1919x1080 [SAR 1:1 DAR 16:9], 4000 kb/s, 29.97 fps, 30 tbr\n  Stream #0:1: Audio: aac, 48000 Hz, stereo";
  assert.deepEqual(probeText(t), { w: 1920, h: 1080, fps: 30, audio: true });
  assert.equal(probeText("Stream #0:0: Video: png, rgba, 640x480").audio, false);
});

test("a dip to black between clips: fades in after the first and out before the last, never longer than a third", () => {
  const g = (a: string[]) => a[a.indexOf("-filter_complex") + 1]!;
  const x = g(cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 3 }, { from: 5, to: 5.6 }], true, undefined, undefined, undefined, undefined, undefined, 0.5));
  assert.match(x, /\[v0\]/);
  assert.match(x, /setpts=PTS-STARTPTS,fade=t=out:st=2\.500:d=0\.500\[v0\]/);
  assert.match(x, /fade=t=in:st=0:d=0\.200\[v1\]/);
  assert.match(x, /afade=t=out:st=2\.500:d=0\.500\[a0\]/);
  assert.doesNotMatch(g(cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 3 }], true, undefined, undefined, undefined, undefined, undefined, 0.5)), /fade=/);
});

test("text over the picture: each PNG is a still input laid over the frame while it shows, before the new shape", () => {
  const a = cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 4 }], true, undefined, undefined, "9:16", undefined, undefined, 0, [{ file: "t1.png", start: 0.5, end: 2 }, { file: "t2.png", start: 2, end: 4 }]);
  const g = a[a.indexOf("-filter_complex") + 1]!;
  assert.ok(a.join(" ").includes("-loop 1 -t 4.000 -protocol_whitelist file,pipe -i t1.png -loop 1 -t 4.000 -protocol_whitelist file,pipe -i t2.png"));
  assert.match(g, /\[1:v\]format=rgba,fade=t=in:st=0\.500:d=0\.250:alpha=1,fade=t=out:st=1\.750:d=0\.250:alpha=1\[x0\];\[vj\]\[x0\]overlay=0:0:enable='between\(t,0\.500,2\.000\)'\[t0\]/);
  assert.match(g, /\[t0\]\[x1\]overlay=0:0:enable='between\(t,2\.000,4\.000\)'\[v\];\[v\]crop=/);
});

test("a clip's speed: the picture's timestamps divided, the sound through atempo (two steps past 2× or under 0.5×)", () => {
  const a = cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 4, speed: 2 }, { from: 4, to: 5, speed: 0.25 }], true);
  const g = a[a.indexOf("-filter_complex") + 1]!;
  assert.match(g, /setpts=PTS-STARTPTS,setpts=PTS\/2\.0000\[v0\]/);
  assert.match(g, /asetpts=PTS-STARTPTS,atempo=2\.0000\[a0\]/);
  assert.match(g, /atempo=0\.5,atempo=0\.5000\[a1\]/);
  assert.deepEqual(checkSegments([{ from: 0, to: 1, speed: 2 }]), [{ from: 0, to: 1, speed: 2 }]);
  assert.throws(() => checkSegments([{ from: 0, to: 1, speed: 8 }]));
});

test("a clip's volume goes into its sound", () => {
  const a = cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 2, volume: 0.5 }, { from: 2, to: 3 }], true);
  const g = a[a.indexOf("-filter_complex") + 1]!;
  assert.match(g, /asetpts=PTS-STARTPTS,volume=0\.50\[a0\]/);
  assert.doesNotMatch(g, /\[a1\].*volume/);
  assert.throws(() => checkSegments([{ from: 0, to: 1, volume: 3 }]));
});

test("the export's size (only down, even widths) and quality", () => {
  const a = cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 2 }], true, undefined, undefined, "9:16", undefined, undefined, 0, [], { height: 720, quality: "small" });
  const g = a[a.indexOf("-filter_complex") + 1]!;
  assert.match(g, /\[vc\]scale=-2:'min\(ih,720\)'\[vh\]/);
  assert.equal(a[a.indexOf("-map") + 1], "[vh]");
  assert.equal(a[a.indexOf("-crf") + 1], "27");
  const b = cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 2 }], true, undefined, undefined, undefined, undefined, undefined, 0, [], { height: 333 });
  assert.doesNotMatch(b[b.indexOf("-filter_complex") + 1]!, /scale=-2/);
  assert.equal(b[b.indexOf("-crf") + 1], "20");
});

test("a transition between clips holds each clip's end and blends it into the next, keeping every time", () => {
  const frame = { w: 640, h: 360, fps: 30 };
  const a = cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 2 }, { from: 3, to: 7, speed: 2 }, { from: 6, to: 6.4 }], true, undefined, undefined, undefined, undefined, { clips: [], frame }, 0.4, [], {}, { kind: "dissolve", seconds: 0.6 });
  const g = a[a.indexOf("-filter_complex") + 1]!;
  assert.match(g, /\[v0\]tpad=stop_mode=clone:stop_duration=0\.600\[p1\];\[p1\]\[v1\]xfade=transition=dissolve:duration=0\.600:offset=2\.000\[x1\]/);
  // Half of the 0.4 s clip at most, at the end of the first two (2 + 2 s).
  assert.match(g, /\[x1\]tpad=stop_mode=clone:stop_duration=0\.200\[p2\];\[p2\]\[v2\]xfade=transition=dissolve:duration=0\.200:offset=4\.000\[v\]/);
  assert.match(g, /\[a0\]\[a1\]\[a2\]concat=n=3:v=0:a=1\[a\]/);
  assert.match(g, /settb=AVTB/);
  assert.doesNotMatch(g, /fade=t=in/); // the dip is not added on top
  const b = cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 2 }, { from: 3, to: 4 }], true, undefined, undefined, undefined, undefined, { clips: [], frame }, 0, [], {}, { kind: "nope", seconds: 1 });
  assert.doesNotMatch(b[b.indexOf("-filter_complex") + 1]!, /xfade/);
});

test("each cut can have its own way in: a plain cut, another transition, or the edit's", () => {
  const frame = { w: 640, h: 360, fps: 30 };
  const segs = checkSegments([{ from: 0, to: 2 }, { from: 2, to: 4, into: { kind: "cut", seconds: 1 } }, { from: 4, to: 6, into: { kind: "slideleft", seconds: 0.4 } }, { from: 6, to: 8 }, { from: 8, to: 9, into: { kind: "rm -rf", seconds: 1 } }]);
  assert.equal(segs[4]!.into, undefined); // not a listed one: dropped
  const a = cutArgs("in.mp4", "out.mp4", segs, true, undefined, undefined, undefined, undefined, { clips: [], frame }, 0, [], {}, { kind: "dissolve", seconds: 0.6 });
  const g = a[a.indexOf("-filter_complex") + 1]!;
  assert.match(g, /\[v0\]\[v1\]concat=n=2:v=1:a=0\[x1\]/);
  assert.match(g, /xfade=transition=slideleft:duration=0\.400:offset=4\.000\[x2\]/);
  assert.match(g, /xfade=transition=dissolve:duration=0\.600:offset=6\.000\[x3\]/);
  assert.match(g, /xfade=transition=dissolve:duration=0\.500:offset=8\.000\[v\]/);
  // Without an edit-wide one, only the cut that has its own.
  const b = cutArgs("in.mp4", "out.mp4", segs.slice(0, 4), true, undefined, undefined, undefined, undefined, { clips: [], frame });
  const h = b[b.indexOf("-filter_complex") + 1]!;
  assert.equal((h.match(/xfade/g) ?? []).length, 1);
});

test("Hebrew caption lines are wrapped in right-to-left marks; others are left as they are", () => {
  assert.equal(bidiLine("שלום, מה נשמע?"), "\u200Fשלום, מה נשמע?\u200F");
  assert.equal(bidiLine("\u200F\u200Fכן.\u200F"), "\u200Fכן.\u200F");
  assert.equal(bidiLine("Hello.\nזה 3D."), "Hello.\n\u200Fזה 3D.\u200F");
  assert.equal(bidiLine("Hello, 42!"), "Hello, 42!");
});

test("silencedetect: the quiet stretches of the sound, an open one closed at the end", () => {
  const a = silenceArgs("in.mp4", -30, 1);
  assert.ok(a.includes("silencedetect=noise=-30dB:d=1.00"));
  assert.ok(a.includes("-vn") && a.at(-1) === "-");
  const log = "[silencedetect @ 0x1] silence_start: 0\n[silencedetect @ 0x1] silence_end: 1.52 | silence_duration: 1.52\n" +
    "[silencedetect @ 0x1] silence_start: 4.2\n[silencedetect @ 0x1] silence_end: 4.2 | silence_duration: 0\n[silencedetect @ 0x1] silence_start: 9.75\n";
  assert.deepEqual(silenceRanges(log, 12), [[0, 1.52], [9.75, 12]]);
  assert.deepEqual(silenceRanges(log), [[0, 1.52]]);
  assert.deepEqual(silenceRanges("silence_end: 3"), []);
});

test("an opacity curve is checked, and fades only the stretch that has one", () => {
  const keys = [{ t: 1, v: 1 }, { t: 0, v: 0, ease: "ease" }, { t: 2, v: 9 }, { t: "x", v: 1 }];
  const [kept, same] = checkSegments([{ from: 0, to: 3, opacity: keys }, { from: 3, to: 5, opacity: [{ t: 0, v: 1 }] }]);
  assert.deepEqual(kept!.opacity, [{ t: 0, v: 0, ease: "ease" }, { t: 1, v: 1 }, { t: 2, v: 1 }]);
  assert.equal(same!.opacity, undefined);
  const g = cutArgs("in.mp4", "out.mp4", [kept!, { from: 3, to: 5 }], false);
  const graph = g[g.indexOf("-filter_complex") + 1]!;
  assert.match(graph, /\[0:v\]trim=start=0:end=3,setpts=PTS-STARTPTS,format=yuv420p,geq=lum='16\+\(lum\(X,Y\)-16\)\*\(if\(lt\(T,0\),0,/);
  assert.equal((graph.match(/geq=/g) ?? []).length, 1);
});

test("size and place curves are checked, clamped, and dropped when they change nothing", () => {
  const [a, b] = checkSegments([
    { from: 0, to: 3, scale: [{ t: 0, v: 1 }, { t: 1, v: 9 }], x: [{ t: 0, v: -5 }], y: [{ t: 0, v: 0 }] },
    { from: 3, to: 5, scale: [{ t: 0, v: 1 }], x: "2; rm" },
  ]);
  assert.deepEqual(a!.scale, [{ t: 0, v: 1 }, { t: 1, v: 4 }]);
  assert.deepEqual(a!.x, [{ t: 0, v: -1 }]);
  assert.equal(a!.y, undefined);
  assert.equal(b!.scale, undefined);
  assert.equal(b!.x, undefined);
  assert.equal(hasTransform(a!), true);
  assert.equal(hasTransform(b!), false);
});

test("a stretch with size or place keys is laid over black by time, the others are untouched", () => {
  const [moving] = checkSegments([{ from: 0, to: 2, scale: [{ t: 0, v: 1 }, { t: 1, v: 2 }], x: [{ t: 0, v: 0 }, { t: 1, v: 0.5 }] }]);
  const g = cutArgs("in.mp4", "out.mp4", [moving!, { from: 2, to: 4 }], false, undefined, undefined, undefined, undefined, { clips: [], frame: { w: 640, h: 360, fps: 30 } });
  const graph = g[g.indexOf("-filter_complex") + 1]!;
  assert.match(graph, /scale=w='max\(2,trunc\(640\*\(if\(lt\(t,0\),1,if\(lt\(t,1\),1\+\(1\)\*\(\(t-0\)\/1\),2\)\)\)\/2\)\*2\)'.*:eval=frame\[z0\];color=c=black:s=640x360:r=30,format=yuv420p\[g0\];\[g0\]\[z0\]overlay=x='\(main_w-overlay_w\)\/2\+\(if\(lt\(t,0\)/);
  assert.match(graph, /:y='\(main_h-overlay_h\)\/2\+\(0\)\*main_h':eval=frame:shortest=1/);
  assert.equal((graph.match(/overlay=/g) ?? []).length, 1);
  // The second stretch has no curves: it is fitted into the frame only.
  assert.match(graph, /\[0:v\]trim=start=2:end=4,setpts=PTS-STARTPTS,scale=640:360[^;]*format=yuv420p\[v1\]/);
});

test("giving up on the shot search ends FFmpeg too", { skip: process.platform === "win32" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-scenes-"));
  // A stand-in FFmpeg that writes its process id and then runs far longer than the caller waits.
  const fake = join(dir, "ffmpeg");
  await writeFile(fake, `#!/bin/sh\necho $$ > "${join(dir, "pid")}"\nexec sleep 30\n`, { mode: 0o755 });
  await assert.rejects(findScenes(fake, "in.mp4", 0.3, AbortSignal.timeout(500)));
  const pid = Number(await readFile(join(dir, "pid"), "utf8"));
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  for (let i = 0; i < 50 && alive(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(alive(), false);
});
