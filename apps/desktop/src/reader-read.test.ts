import assert from "node:assert/strict";
import { test } from "node:test";
import { READER_CHUNK, READER_SCOPED_TEXT, readInParts } from "./reader-read.js";

test("reader read: a big page comes back in parts, the controls last without the page's layout text", async () => {
  const big = "Deep Research report line. ".repeat(4000); // ~108,000 characters
  const calls: string[] = [];
  const page = await readInParts(async (code) => {
    calls.push(code);
    if (code.startsWith("(globalThis.__kesherReaderText =")) return big.length;
    const m = /\.slice\((\d+), (\d+)\)$/.exec(code);
    if (m) return big.slice(Number(m[1]), Number(m[2]));
    assert.match(code, /readPage\(\{ text: false \}\)/);
    return { url: "https://gemini.google.com/app/abc123", title: "Gemini", text: "", elements: ['1: button "Open"'] };
  });
  assert.equal(page.text, big, "the parts join into the whole text");
  assert.equal(calls.length, 2 + Math.ceil(big.length / READER_CHUNK), "one call for the size, one per part, one for the controls");
  assert.deepEqual(page.elements, ['1: button "Open"']);
});

test("reader read: an empty page makes no part calls; the page script is valid JavaScript", async () => {
  let n = 0;
  const page = await readInParts(async (code) => (n++, code.includes("__kesherReaderText =") ? 0 : { url: "u", elements: [] }));
  assert.equal(n, 2);
  assert.equal(page.text, "");
  assert.equal(typeof new Function(`return ${READER_SCOPED_TEXT}`)(), "function");
  assert.match(READER_SCOPED_TEXT, /\[Research document\]/, "the report's marker is core's RESEARCH_DOC");
});
