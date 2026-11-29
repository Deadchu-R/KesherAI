import { test } from "node:test";
import assert from "node:assert/strict";
import { hasHebrew, LiveTranslation, SentenceSplitter, type SentenceChunk } from "./sentence-stream.js";

/** Feeds a text in small pieces and collects every chunk. */
function split(text: string, size = 3): SentenceChunk[] {
  const s = new SentenceSplitter();
  const out: SentenceChunk[] = [];
  for (let i = 0; i < text.length; i += size) out.push(...s.push(text.slice(i, i + size)));
  out.push(...s.flush());
  return out;
}

test("splits English sentences at . ! ? and line breaks, keeping the whitespace", () => {
  const c = split("Hello there. How are you? Fine!\nNext line");
  assert.deepEqual(c.map((x) => x.text), ["Hello there.", "How are you?", "Fine!", "Next line"]);
  assert.equal(c.map((x) => x.text + x.gap).join(""), "Hello there. How are you? Fine!\nNext line");
});

test("splits Hebrew sentences (and the sof pasuq), and does not cut numbers like 3.5", () => {
  const c = split("שלום לך. מה שלומך? גרסה 3.5 יצאה׃ סוף");
  assert.deepEqual(c.map((x) => x.text), ["שלום לך.", "מה שלומך?", "גרסה 3.5 יצאה׃", "סוף"]);
});

test("a sentence is held until the space after its mark arrives (a stream can stop mid-way)", () => {
  const s = new SentenceSplitter();
  assert.deepEqual(s.push("Done."), []);
  assert.deepEqual(s.push(" Next").map((x) => x.text), ["Done."]);
});

test("code blocks and inline code are never cut or translated", () => {
  const c = split("Run this:\n```js\nconst a = 1. b = 2;\n```\nThen `x.y()` works. Ok.");
  assert.deepEqual(c.map((x) => [x.text, x.keep]), [
    ["Run this:", false],
    ["```js\nconst a = 1. b = 2;\n```", true],
    ["Then `x.y()` works.", false],
    ["Ok.", false],
  ]);
  // An unclosed fence at the end comes out as it is.
  assert.deepEqual(split("```\nhalf").map((x) => x.keep), [true]);
});

test("live translation: sentences are translated in order while the stream goes on; code passes through", async () => {
  const parts: string[] = [];
  const live = new LiveTranslation(async (s) => `[${s}]`, (p) => parts.push(p), new AbortController().signal);
  for (const d of ["One. Tw", "o.\n```\ncode.\n```\n", "Three"]) live.push(d);
  const all = await live.finish();
  assert.equal(all, "[One.] [Two.]\n```\ncode.\n```\n[Three]");
  assert.equal(parts.length, 4);
});

test("live translation: a failed sentence makes finish() reject (the caller keeps the original)", async () => {
  const live = new LiveTranslation(async () => Promise.reject(new Error("no translator")), () => undefined, new AbortController().signal);
  live.push("One. Two.");
  await assert.rejects(live.finish(), /no translator/);
});

test("hasHebrew", () => {
  assert.equal(hasHebrew("מה השעה"), true);
  assert.equal(hasHebrew("what time"), false);
});
