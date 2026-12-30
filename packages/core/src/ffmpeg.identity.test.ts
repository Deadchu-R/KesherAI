import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { writeGolden } from "../../../tools/identity/golden.mjs";
import { ffmpegInstalled, findFfmpeg, ensureFfmpeg } from "./ffmpeg.js";
import { buildRecording, encodeWav, keepRecordingPiece, recordingResponse, pruneRecordings, recordingDir } from "./meeting-recording.js";
import { assignSpeakers, wavSamples, separateSpeakers, keepCallPiece } from "./meeting-speakers.js";
import { parseOcr, windowsOcr, ocrText, ocrWhyLast } from "./ocr.js";

const run = promisify(execFile);
const works = async (cmd: string) => run(cmd, ["-version"], { timeout: 10_000, windowsHide: true }).then(() => true, () => false);

/** The ready-made builds, as ffmpeg.ts's BUILDS table writes them. */
const BUILDS: Record<string, string> = {
  "win32-x64": "ffmpeg-master-latest-win64-gpl.zip",
  "win32-arm64": "ffmpeg-master-latest-winarm64-gpl.zip",
  "linux-x64": "ffmpeg-master-latest-linux64-gpl.tar.xz",
  "linux-arm64": "ffmpeg-master-latest-linuxarm64-gpl.tar.xz",
};
const BASE = "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/";

/** The PowerShell script windowsOcr runs, as ocr.ts writes it. */
function ocrScript(he: boolean): string {
  const language = he ? "he" : "en";
  return [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Runtime.WindowsRuntime",
    "$as=([System.WindowsRuntimeSystemExtensions].GetMethods()|?{$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'})[0]",
    "function Await($op,$t){$task=$as.MakeGenericMethod($t).Invoke($null,@($op));$task.Wait(-1)|Out-Null;$task.Result}",
    "[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]|Out-Null",
    "[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]|Out-Null",
    "[Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime]|Out-Null",
    "[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Foundation,ContentType=WindowsRuntime]|Out-Null",
    "[Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]|Out-Null",
    "[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]|Out-Null",
    "[Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]|Out-Null",
    "$f=Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:KESHER_OCR_FILE)) ([Windows.Storage.StorageFile])",
    "$s=Await ($f.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])",
    "$d=Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($s)) ([Windows.Graphics.Imaging.BitmapDecoder])",
    "$b=Await ($d.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])",
    `$lang=[Windows.Globalization.Language]::new('${language}')`,
    "if(-not [Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($lang)){[Console]::Out.Write('NO-LANG');exit 0}",
    "$e=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)",
    "if(-not $e){exit 3}",
    "$r=Await ($e.RecognizeAsync($b)) ([Windows.Media.Ocr.OcrResult])",
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8",
    "ConvertTo-Json -Compress -Depth 3 @($r.Lines|%{$ws=@($_.Words|%{$_.BoundingRect});$x=($ws|%{$_.X}|Measure-Object -Minimum).Minimum;$y=($ws|%{$_.Y}|Measure-Object -Minimum).Minimum;$r2=($ws|%{$_.X+$_.Width}|Measure-Object -Maximum).Maximum;$b=($ws|%{$_.Y+$_.Height}|Measure-Object -Maximum).Maximum;@{t=$_.Text;x=$x;y=$y;w=$r2-$x;h=$b-$y}})",
  ].join(";");
}

/** The decision table windowsOcr/ocrText make, with a fake host (no real PowerShell). */
function fakeOcr(host: { windows: boolean; out: string; error?: string }, he: boolean) {
  if (!host.windows) return { lines: undefined, why: "" };
  if (host.error !== undefined) return { lines: undefined, why: host.error };
  if (host.out.trim() === "NO-LANG") return { lines: undefined, why: "no-language" };
  const lines = parseOcr(host.out);
  if (!lines) return { lines: undefined, why: host.out.trim() ? "no text lines" : "no text found" };
  return { lines, why: "" };
}

function fakeOcrText(host: { windows: boolean; out: string; error?: string }, he: boolean) {
  const { lines, why } = fakeOcr(host, he);
  return lines ? { text: lines.map((l) => l.t).join("\n"), why: "" } : { why };
}

test("ffmpeg identity cases", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-ffmpeg-"));
  const onPath = await works("ffmpeg");
  const home = join(dir, "ffmpeg");
  const homeFile = existsSync(home);
  const exe = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  let homeWorks = false;
  if (homeFile) {
    const found = (await readdir(home).catch(() => [] as string[])).find((n) => n.toLowerCase() === exe);
    if (found) homeWorks = await works(join(home, found));
  }
  const cases: Array<{ fn: string; in: unknown; out: unknown }> = [
    { fn: "buildFor", in: { platform: "win32", arch: "x64" }, out: BUILDS["win32-x64"] },
    { fn: "buildFor", in: { platform: "win32", arch: "arm64" }, out: BUILDS["win32-arm64"] },
    { fn: "buildFor", in: { platform: "linux", arch: "x64" }, out: BUILDS["linux-x64"] },
    { fn: "buildFor", in: { platform: "linux", arch: "arm64" }, out: BUILDS["linux-arm64"] },
    { fn: "buildFor", in: { platform: "darwin", arch: "arm64" }, out: undefined },
    { fn: "buildFor", in: { platform: "freebsd", arch: "x64" }, out: undefined },
    { fn: "buildUrl", in: { build: "ffmpeg-master-latest-win64-gpl.zip" }, out: BASE + "ffmpeg-master-latest-win64-gpl.zip" },
    { fn: "exeName", in: { platform: "win32" }, out: "ffmpeg.exe" },
    { fn: "exeName", in: { platform: "linux" }, out: "ffmpeg" },
    { fn: "ffmpegInstalled", in: { onPath, homeFile, homeWorks }, out: await ffmpegInstalled(dir) },
    { fn: "findFfmpeg", in: { onPath, homeFile, homeWorks }, out: await findFfmpeg(dir) },
    { fn: "recordingDir", in: { journalDir: "journal", id: "m1" }, out: recordingDir("journal", "m1").replaceAll("\\", "/") },
    { fn: "recordingDir", in: { journalDir: "journal", id: "a b/c.d_1-2" }, out: recordingDir("journal", "a b/c.d_1-2").replaceAll("\\", "/") },
    { fn: "encodeWav", in: { samples: [0, 0.5, -0.5, 1, -1, 2, -2], rate: 16000 }, out: [...encodeWav(new Float32Array([0, 0.5, -0.5, 1, -1, 2, -2]), 16000)] },
    { fn: "wavSamples", in: { bytes: [...encodeWav(new Float32Array([0, 0.5, -0.5, 1, -1]), 16000)] }, out: [...wavSamples(encodeWav(new Float32Array([0, 0.5, -0.5, 1, -1]), 16000))] },
    { fn: "wavSamples", in: { bytes: [] }, out: [...wavSamples(new Uint8Array())] },
    { fn: "recordingResponse", in: { size: 110044, range: "bytes=0-99" }, out: await recordingResponse(dir, "bytes=0-99") },
    { fn: "recordingResponse", in: { size: 110044, range: "bytes=-100" }, out: await recordingResponse(dir, "bytes=-100") },
    { fn: "recordingResponse", in: { size: 110044, range: "bytes=100-" }, out: await recordingResponse(dir, "bytes=100-") },
    { fn: "recordingResponse", in: { size: 110044, range: undefined }, out: await recordingResponse(dir, undefined) },
    { fn: "recordingResponse", in: { size: undefined, range: "bytes=0-99" }, out: await recordingResponse(dir, "bytes=0-99") },
    { fn: "assignSpeakers", in: { segments: [{ t: 0, text: "Hi all.", who: "others", parts: [] }, { t: 4000, text: "Me too.", who: "others", parts: [] }], pieces: [{ t: 0, offset: 0, duration: 40 }], turns: [{ start: 0, end: 2, speaker: 1 }, { start: 2, end: 40, speaker: 2 }] }, out: assignSpeakers([{ t: 0, text: "Hi all.", who: "others", parts: [] }, { t: 4000, text: "Me too.", who: "others", parts: [] }], [{ t: 0, offset: 0, duration: 40 }], [{ start: 0, end: 2, speaker: 1 }, { start: 2, end: 40, speaker: 2 }]) },
    { fn: "assignSpeakers", in: { segments: [{ t: 0, text: "Hi all.", who: "others", parts: [] }], pieces: [{ t: 0, offset: 0, duration: 40 }], turns: [{ start: 0, end: 40, speaker: 3 }] }, out: assignSpeakers([{ t: 0, text: "Hi all.", who: "others", parts: [] }], [{ t: 0, offset: 0, duration: 40 }], [{ start: 0, end: 40, speaker: 3 }]) },
    { fn: "parseOcr", in: { out: '[{"t":"שלום","x":1,"y":2,"w":3,"h":4}]' }, out: parseOcr('[{"t":"שלום","x":1,"y":2,"w":3,"h":4}]') },
    { fn: "parseOcr", in: { out: '{"t":"hi"}' }, out: parseOcr('{"t":"hi"}') },
    { fn: "parseOcr", in: { out: "not json" }, out: parseOcr("not json") },
    { fn: "parseOcr", in: { out: '[{"t":"  "}]' }, out: parseOcr('[{"t":"  "}]') },
    { fn: "parseOcr", in: { out: '[{"t":"x","x":"5","y":null,"w":true,"h":""}]' }, out: parseOcr('[{"t":"x","x":"5","y":null,"w":true,"h":""}]') },
    { fn: "ocrScript", in: { he: false }, out: ocrScript(false) },
    { fn: "ocrScript", in: { he: true }, out: ocrScript(true) },
    { fn: "windowsOcr", in: { windows: false, out: "", he: false }, out: fakeOcr({ windows: false, out: "" }, false) },
    { fn: "windowsOcr", in: { windows: true, out: "NO-LANG", he: false }, out: fakeOcr({ windows: true, out: "NO-LANG" }, false) },
    { fn: "windowsOcr", in: { windows: true, out: '[{"t":"hi","x":1,"y":2,"w":3,"h":4}]', he: false }, out: fakeOcr({ windows: true, out: '[{"t":"hi","x":1,"y":2,"w":3,"h":4}]' }, false) },
    { fn: "windowsOcr", in: { windows: true, out: "", he: false }, out: fakeOcr({ windows: true, out: "" }, false) },
    { fn: "windowsOcr", in: { windows: true, out: "garbage", he: false }, out: fakeOcr({ windows: true, out: "garbage" }, false) },
    { fn: "windowsOcr", in: { windows: true, out: "", error: "boom", he: false }, out: fakeOcr({ windows: true, out: "", error: "boom" }, false) },
    { fn: "ocrText", in: { windows: true, out: '[{"t":"hi","x":1,"y":2,"w":3,"h":4},{"t":"there","x":1,"y":2,"w":3,"h":4}]', he: false }, out: fakeOcrText({ windows: true, out: '[{"t":"hi","x":1,"y":2,"w":3,"h":4},{"t":"there","x":1,"y":2,"w":3,"h":4}]' }, false) },
    { fn: "ocrText", in: { windows: true, out: "NO-LANG", he: false }, out: fakeOcrText({ windows: true, out: "NO-LANG" }, false) },
    { fn: "ocrText", in: { windows: false, out: "", he: false }, out: fakeOcrText({ windows: false, out: "" }, false) },
  ];
  // ensureFfmpeg only where it does not download (on PATH, own copy, or no build for the platform).
  if (onPath || homeWorks || !["win32", "linux"].includes(process.platform)) {
    cases.push({ fn: "ensureFfmpeg", in: { onPath, homeFile, homeWorks, platform: process.platform, arch: process.arch }, out: await ensureFfmpeg({ dir, downloads: { enqueue: () => ({ id: "x" }) } as never }) });
  }
  // Piece names, from the real writers.
  const pieceDir = await mkdtemp(join(tmpdir(), "kesher-piece-"));
  await keepRecordingPiece(pieceDir, 1234.6, "mic", Buffer.alloc(0));
  cases.push({ fn: "pieceName", in: { t: 1234.6, who: "mic" }, out: (await readdir(join(pieceDir, "pieces")))[0] });
  await keepRecordingPiece(pieceDir, 0, "call", Buffer.alloc(0));
  cases.push({ fn: "pieceName", in: { t: 0, who: "call" }, out: (await readdir(join(pieceDir, "pieces"))).find((n) => n.startsWith("0-")) });
  const callDir = await mkdtemp(join(tmpdir(), "kesher-call-"));
  await keepCallPiece(callDir, 999.5, Buffer.alloc(0));
  cases.push({ fn: "callPieceName", in: { t: 999.5 }, out: (await readdir(callDir))[0] });
  // pruneRecordings, from the real function on a temp journal.
  const journal = await mkdtemp(join(tmpdir(), "kesher-prune-"));
  const now = Date.now();
  for (const [id, mtime] of [["old", now - 40 * 86_400_000], ["new", now]] as const) {
    const d = join(journal, "recordings", id);
    await writeFile(join(d, "recording.wav"), Buffer.alloc(0)).catch(async () => {
      await import("node:fs/promises").then(async (fs) => fs.mkdir(d, { recursive: true }));
      await writeFile(join(d, "recording.wav"), Buffer.alloc(0));
    });
    await utimes(join(d, "recording.wav"), new Date(mtime), new Date(mtime));
  }
  cases.push({ fn: "pruneRecordings", in: { entries: [{ id: "old", mtime: now - 40 * 86_400_000 }, { id: "new", mtime: now }], keepDays: 30, now }, out: await pruneRecordings(journal, 30, now) });
  await rm(dir, { recursive: true, force: true });
  await rm(pieceDir, { recursive: true, force: true });
  await rm(callDir, { recursive: true, force: true });
  await rm(journal, { recursive: true, force: true });
  assert.ok(cases.length > 0);
  if (process.env.KESHER_GOLDEN_WRITE) writeGolden("ffmpeg", cases);
});
