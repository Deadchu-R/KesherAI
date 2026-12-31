import { test } from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, readdir, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/** What the faked programs answer. No real program or download runs in this test. */
const host = { onPath: false, homeWorks: false, ocr: "", error: undefined as string | undefined, script: "" };

function fakeExecFile(cmd: string, args: string[], _opts: unknown, done: (err: unknown, out?: string, stderr?: string) => void): void {
  if (cmd === "powershell.exe") {
    host.script = args[args.length - 1]!;
    if (host.error !== undefined) done(new Error("failed"), "", host.error);
    else done(null, host.ocr, "");
    return;
  }
  const ok = cmd === "ffmpeg" ? host.onPath : host.homeWorks;
  done(ok ? null : new Error("not found"), "", "");
}

/** Runs `fn` as if on this platform and processor. */
async function on<T>(platform: string, arch: string, fn: () => Promise<T>): Promise<T> {
  const was = [Object.getOwnPropertyDescriptor(process, "platform")!, Object.getOwnPropertyDescriptor(process, "arch")!] as const;
  Object.defineProperty(process, "platform", { ...was[0], value: platform });
  Object.defineProperty(process, "arch", { ...was[1], value: arch });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, "platform", was[0]);
    Object.defineProperty(process, "arch", was[1]);
  }
}

test("ffmpeg, recordings, speakers and OCR match their golden cases", async (t) => {
  // Replaced by hand: `mock.method` would keep the real function's promisify hook, and so run real programs.
  const real = childProcess.execFile;
  childProcess.execFile = fakeExecFile as never;
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.execFile = real;
    syncBuiltinESMExports();
  });
  // Imported after the fake: ffmpeg.ts keeps `execFile` when it loads.
  const { ffmpegInstalled, findFfmpeg, ensureFfmpeg } = await import("./ffmpeg.js");
  const rec = await import("./meeting-recording.js");
  const speakers = await import("./meeting-speakers.js");
  const ocr = await import("./ocr.js");

  const root = await mkdtemp(join(tmpdir(), "kesher-ffmpeg-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fresh = () => mkdtemp(join(root, "d-"));
  const cases: Array<{ fn: string; in: unknown; out: unknown }> = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out === undefined ? null : out });

  for (const onPath of [true, false]) {
    for (const homeFile of [true, false]) {
      for (const homeWorks of homeFile ? [true, false] : [false]) {
        const dir = await fresh();
        if (homeFile) {
          await mkdir(join(dir, "ffmpeg", "bin"), { recursive: true });
          await writeFile(join(dir, "ffmpeg", "bin", "ffmpeg.exe"), "");
        }
        Object.assign(host, { onPath, homeWorks });
        const input = { onPath, homeFile, homeWorks };
        // The program's place differs per machine; the Rust fake names it like this.
        const named = (p?: string) => (p && p !== "ffmpeg" ? "engines/ffmpeg/ffmpeg.exe" : p);
        await on("win32", "x64", async () => {
          add("ffmpegInstalled", input, await ffmpegInstalled(dir));
          add("findFfmpeg", input, named(await findFfmpeg(dir)));
          if (onPath || homeWorks) add("ensureFfmpeg", { ...input, platform: "win32", arch: "x64" }, named(await ensureFfmpeg({ dir, downloads: {} as never })));
        });
      }
    }
  }
  Object.assign(host, { onPath: false, homeWorks: false });
  for (const [platform, arch] of [["win32", "x64"], ["win32", "arm64"], ["linux", "x64"], ["linux", "arm64"], ["darwin", "arm64"], ["freebsd", "x64"]] as const) {
    const dir = await fresh();
    let url: string | undefined;
    const downloads = {
      enqueue: (o: { url: string }) => {
        url = o.url;
        throw new Error("stop here");
      },
    };
    const why = await on(platform, arch, () => ensureFfmpeg({ dir, downloads: downloads as never }).then(() => "", (e: Error) => e.message));
    add("buildFor", { platform, arch }, url?.slice(url.lastIndexOf("/") + 1));
    if (url) add("buildUrl", { build: basename(url) }, url);
    else add("ensureFfmpeg", { onPath: false, homeFile: false, homeWorks: false, platform, arch }, why);
  }

  for (const [journalDir, id] of [["journal", "m1"], ["journal", "a b/c.d_1-2"], ["journal", "../.."], ["journal", "שלום"]] as const) {
    add("recordingDir", { journalDir, id }, rec.recordingDir(journalDir, id).replaceAll("\\", "/"));
  }
  for (const [at, who] of [[1234.6, "mic"], [0, "call"], [7.4, undefined]] as const) {
    const dir = await fresh();
    await rec.keepRecordingPiece(dir, at, who, Buffer.alloc(0));
    add("pieceName", { t: at, who }, (await readdir(join(dir, "pieces")))[0]);
  }
  {
    const dir = await fresh();
    await speakers.keepCallPiece(dir, 999.5, Buffer.alloc(0));
    add("callPieceName", { t: 999.5 }, (await readdir(dir))[0]);
  }
  const samples = [0, 0.5, -0.5, 1, -1, 2, -2];
  const wav = rec.encodeWav(new Float32Array(samples), 16000);
  add("encodeWav", { samples, rate: 16000 }, [...wav]);
  add("wavSamples", { bytes: [...wav] }, [...speakers.wavSamples(wav)]);
  add("wavSamples", { bytes: [] }, [...speakers.wavSamples(Buffer.alloc(0))]);

  const built = [{ t: 1000, who: "me", samples: [0.25, 0.5, 0.25] }, { t: 1001, who: "others", samples: [0.5, -0.5] }];
  for (const pieces of [built, []]) {
    const dir = await fresh();
    for (const p of pieces) await rec.keepRecordingPiece(dir, p.t, p.who, rec.encodeWav(new Float32Array(p.samples)));
    const info = await rec.buildRecording(dir);
    add("buildRecording", { pieces }, info ? { info, wav: [...(await readFile(join(dir, "recording.wav")))] } : undefined);
  }

  const served = await fresh();
  await writeFile(join(served, "recording.wav"), Buffer.alloc(110044));
  for (const [dir, size] of [[served, 110044], [root, undefined]] as const) {
    for (const range of ["bytes=0-99", "bytes=-100", "bytes=100-", "bytes=-", "nonsense", undefined]) {
      const r = await rec.recordingResponse(dir, range);
      if (r) await new Promise<void>((done) => (r.body as import("node:fs").ReadStream).once("close", () => done()).destroy());
      add("recordingResponse", { size, range }, r && { status: r.status, headers: r.headers });
    }
  }

  const now = 1_800_000_000_000;
  const entries = [{ id: "old", mtime: now - 40 * 86_400_000 }, { id: "new", mtime: now }];
  const journal = await fresh();
  for (const e of entries) {
    const d = join(journal, "recordings", e.id);
    await mkdir(d, { recursive: true });
    await writeFile(join(d, "recording.wav"), "");
    for (const p of [join(d, "recording.wav"), d]) await utimes(p, new Date(e.mtime), new Date(e.mtime));
  }
  add("pruneRecordings", { entries, keepDays: 30, now }, await rec.pruneRecordings(journal, 30, now));

  const two = [{ t: 0, text: "Hi all.", who: "others" as const, parts: [] }, { t: 4000, text: "Me too.", who: "others" as const, parts: [] }];
  const piece = [{ t: 0, offset: 0, duration: 40 }];
  for (const turns of [[{ start: 0, end: 2, speaker: 1 }, { start: 2, end: 40, speaker: 2 }], [{ start: 0, end: 40, speaker: 3 }], []]) {
    add("assignSpeakers", { segments: two, pieces: piece, turns }, speakers.assignSpeakers(two, piece, turns));
  }
  for (const kept of [[{ t: 4000, seconds: 2 }, { t: 0, seconds: 1 }], []]) {
    const dir = await fresh();
    for (const k of kept) await speakers.keepCallPiece(dir, k.t, rec.encodeWav(new Float32Array(k.seconds * 16000)));
    const turns = [{ start: 0, end: 1, speaker: 5 }, { start: 1, end: 3, speaker: 2 }];
    const engine = { diarize: async () => turns };
    add("separateSpeakers", { pieces: kept, segments: two, turns }, await speakers.separateSpeakers(engine as never, dir, two));
  }

  for (const out of ['[{"t":"שלום","x":1,"y":2,"w":3,"h":4}]', '{"t":"hi"}', "not json", '[{"t":"  "}]', '[{"t":"x","x":"5","y":null,"w":true,"h":""}]', "\ufeff[null,{\"t\":1},{\"t\":\"a\"}]"]) {
    add("parseOcr", { out }, ocr.parseOcr(out));
  }
  const png = Buffer.from("png");
  const lines = '[{"t":"hi","x":1,"y":2,"w":3,"h":4},{"t":"there","x":1,"y":2,"w":3,"h":4}]';
  const hosts = [{ windows: false, out: "" }, { windows: true, out: "NO-LANG" }, { windows: true, out: lines }, { windows: true, out: "" }, { windows: true, out: "garbage" }, { windows: true, out: "", error: "boom" }];
  for (const h of hosts) {
    for (const he of [false, true]) {
      Object.assign(host, { ocr: h.out, error: h.error, script: "" });
      await on(h.windows ? "win32" : "linux", "x64", async () => {
        const found = await ocr.windowsOcr(png, he);
        add("windowsOcr", { ...h, he }, { lines: found, why: ocr.ocrWhyLast() });
        add("ocrText", { ...h, he }, await ocr.ocrText(png, he));
      });
      if (h.out === "NO-LANG") add("ocrScript", { he }, host.script);
    }
  }

  // As JSON reads it back, so missing values compare the same way.
  const plain = cases.map((c) => JSON.stringify(c));
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("ffmpeg", cases);
  assert.deepEqual(readGolden("ffmpeg").map((c) => JSON.stringify(c)), plain);
});
