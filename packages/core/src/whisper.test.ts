import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanTranscript, pickWhisperAsset, wavFrom } from "./whisper.js";

test("whisper output becomes plain text", () => {
  assert.equal(cleanTranscript("[00:00:00.000 --> 00:00:02.000]  שלום, מה שלומך?\n[BLANK_AUDIO]\n[00:00:02.000 --> 00:00:03.000] Fine.\n"), "שלום, מה שלומך? Fine.");
});

test("a WAV header for 16 kHz mono 16-bit", () => {
  const w = wavFrom(new Float32Array([0, 1, -1]));
  assert.equal(w.toString("ascii", 0, 4), "RIFF");
  assert.equal(w.readUInt32LE(24), 16000);
  assert.equal(w.length, 44 + 6);
  assert.equal(w.readInt16LE(46), 32767);
});

test("picks the right whisper.cpp download", () => {
  const names = ["whisper-v1.9.2-xcframework.zip", "whisper-cublas-12.4.0-bin-x64.zip", "whisper-cublas-11.8.0-bin-x64.zip", "whisper-blas-bin-x64.zip", "whisper-bin-Win32.zip", "whisper-bin-x64.zip"].map((name) => ({ name }));
  assert.equal(pickWhisperAsset(names, true)?.name, "whisper-cublas-12.4.0-bin-x64.zip");
  assert.equal(pickWhisperAsset(names, false)?.name, "whisper-bin-x64.zip");
  const now = ["whisper-bin-win-cpu-arm64.zip", "whisper-bin-win-cuda-11.8.0-x64.zip", "whisper-bin-win-cuda-12.4.0-x64.zip", "whisper-bin-win-cuda-13.4-arm64.zip", "whisper-bin-x64.zip"].map((name) => ({ name }));
  assert.equal(pickWhisperAsset(now, true)?.name, "whisper-bin-win-cuda-12.4.0-x64.zip");
  assert.equal(pickWhisperAsset(now, false)?.name, "whisper-bin-x64.zip");
  assert.equal(pickWhisperAsset([{ name: "whisper-blas-bin-x64.zip" }], false)?.name, "whisper-blas-bin-x64.zip");
  assert.equal(pickWhisperAsset([{ name: "whisper-v1.9.3-xcframework.zip" }], false), undefined);
});

test("the language whisper detected", async () => {
  const { detectedLanguage } = await import("./whisper.js");
  assert.equal(detectedLanguage("whisper_full_with_state: auto-detected language: he (p = 0.973)"), "he");
  assert.equal(detectedLanguage("auto-detected language: en (p = 0.88)\n"), "en");
  assert.equal(detectedLanguage("nothing"), undefined);
});

// ---- word times (karaoke captions) ----

/** Fake whisper-cli output for `--max-len 1 --split-on-word`: one word per line, punctuation as its own entry sometimes. */
const WORD_LINES = [
  "[00:00:00.000 --> 00:00:00.400]  Hello",
  "[00:00:00.400 --> 00:00:00.500] ,",
  "[00:00:00.500 --> 00:00:01.000]  world",
  "[00:00:01.000 --> 00:00:01.200] [BLANK_AUDIO]",
  "[00:00:02.000 --> 00:00:02.500]  שלום",
  "[00:00:02.500 --> 00:00:03.000]  עולם",
].join("\n");

/** Fake faster-whisper / whisper-server style JSON with word times in seconds. */
const WORD_JSON = JSON.stringify({ segments: [{ start: 0, end: 1, text: " Hello, world", words: [{ word: " Hello,", start: 0, end: 0.5 }, { word: " world", start: 0.5, end: 1 }] }, { start: 2, end: 3, text: " שלום עולם", words: [{ word: " שלום", start: 2, end: 2.5 }, { word: " עולם", start: 2.5, end: 3 }, { word: "x", start: 4, end: 3 }] }] });

test("word lines (--max-len 1) become words, punctuation joins the word before", async () => {
  const { parseWords } = await import("./whisper.js");
  assert.deepEqual(parseWords(WORD_LINES), [
    { start: 0, end: 0.5, text: "Hello," },
    { start: 0.5, end: 1, text: "world" },
    { start: 2, end: 2.5, text: "שלום" },
    { start: 2.5, end: 3, text: "עולם" },
  ]);
});

test("word JSON becomes the same words (bad times dropped); broken JSON gives none", async () => {
  const { parseWords } = await import("./whisper.js");
  const w = parseWords(WORD_JSON);
  assert.deepEqual(w.map((x) => x.text), ["Hello,", "world", "שלום", "עולם"]);
  assert.equal(w[1]!.end, 1);
  assert.deepEqual(parseWords("{ not json"), []);
  assert.deepEqual(parseWords(""), []);
});

test("words land in the piece they were said in; a piece without words stays plain", async () => {
  const { attachWords, speechParts, parseWords } = await import("./whisper.js");
  const parts = speechParts("[00:00:00.000 --> 00:00:01.000]  Hello, world\n[00:00:02.000 --> 00:00:03.000]  שלום עולם\n[00:00:05.000 --> 00:00:06.000]  Late");
  const out = attachWords(parts, parseWords(WORD_LINES));
  assert.deepEqual(out[0]!.words?.map((x) => x.text), ["Hello,", "world"]);
  assert.deepEqual(out[1]!.words?.map((x) => x.text), ["שלום", "עולם"]);
  assert.equal(out[2]!.words, undefined);
  assert.equal(parts[0]!.words, undefined);
});

test("the engine's help tells whether word times are possible", async () => {
  const { supportsWordTimes } = await import("./whisper.js");
  assert.equal(supportsWordTimes("  -ml N, --max-len N  [0] max segment length"), false);
  assert.equal(supportsWordTimes("  -ml N,     --max-len N   [0 ]\n  -sow,      --split-on-word  [false]"), true);
  assert.equal(supportsWordTimes("usage: whisper-cli"), false);
});
