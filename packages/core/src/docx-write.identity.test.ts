import assert from "node:assert/strict";
import test from "node:test";
import { docxLossyFeatures, docxToMarkdown, markdownToDocx } from "./docx-io.js";
// @ts-expect-error plain JavaScript without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpH7wAAAABJRU5ErkJggg==";
const inputs = [
  "", "   \n\n", "Hello world", "# Title\n\n## Sub ##\n\n### שלום עולם\n\n#### d\n\n##### e\n\n###### f\n\n####### g",
  "one\ntwo\nthree", "one  \ntwo\\\nthree", "**bold** *it* ***both*** ~~gone~~ `code` a\\*b 2*3*4 x_*y* **a *b* c** *a* *b*", "**לא** *נטוי* טקסט עם English בפנים",
  "[site](https://example.com/a?b=1&c=2) [mail](mailto:a@example.com) [local](./x.md) [**bold link**](http://example.com)",
  "![pic](data:image/png) ![](data:image/png) ![none](missing.png) ![](missing.png) ![a \"q\" <x> & y](data:image/png)",
  "- a\n- b\n  - c\n\t- d\n\n1. one\n2) two\n   1. deep\n* star\n+ plus\n- שלום", "> quoted **text**\n>no space\n> ציטוט",
  "```js\nconst a = 1 < 2;\n\n  **not bold**\n```\nafter", "```\n```", "```\nunclosed", "---\n***\n___\n\ntext\n\n- - -",
  "| a | b |\n|---|:-:|\n| 1 | 2 \\| 3 |\n| only |\n| x | y | z |\n\nafter", "| שם | גיל |\n| --- | --- |\n| דנה | 3 |", "| | |\n|-|-|\n| | |", "| not a table |\nnext",
  "para\n# heading right after\npara\n- item right after\npara\n> quote\npara\n```\ncode\n```", "crlf line\r\nsecond\r\n\r\nthird", "tab\there & <there> \"quoted\"", "מספר 123 וגם abc",
];

async function cases() {
  const out: unknown[] = [];
  for (const md of inputs) {
    const data = await markdownToDocx("כותרת <1>", md, async (src) => (src.startsWith("data:") ? { data: new Uint8Array(Buffer.from(PNG, "base64")), mimeType: "image/png" } : undefined));
    const back = await docxToMarkdown(data, async (bytes, mime) => `img:${mime}:${bytes.length}`);
    out.push({ md, image: PNG, back, lossy: await docxLossyFeatures(data) });
  }
  return out;
}

test("what is written reads back as the app's own writing does", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("docx_write", made);
  assert.deepEqual((readGolden("docx_write") as unknown[]).map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
