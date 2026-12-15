import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { isolateRuns, textDir } from "./bidi.js";
import { needsAutoDir } from "./auto-dir.js";

describe("isolateRuns", () => {
  test("Hebrew sentence with an English file name and a number isolates both runs", () => {
    const runs = isolateRuns("הקובץ src/app.ts נשמר ב-85%.");
    assert.deepEqual(runs, [
      { text: "הקובץ ", iso: false },
      { text: "src/app.ts", iso: true },
      { text: " נשמר ב-", iso: false },
      { text: "85%", iso: true },
      { text: ".", iso: false },
    ]);
  });

  test("English sentence with a Hebrew word keeps everything as one plain run", () => {
    const runs = isolateRuns("The file is called קובץ in Hebrew.");
    assert.deepEqual(runs, [{ text: "The file is called קובץ in Hebrew.", iso: false }]);
  });

  test("paths, model ids and @mentions inside Hebrew are isolated", () => {
    const runs = isolateRuns("המודל qwen-image-2512-Q4_K_M.gguf נטען מ-@user ב-C:\\Models\\dir.");
    const iso = runs.filter((r) => r.iso).map((r) => r.text);
    assert.ok(iso.includes("qwen-image-2512-Q4_K_M.gguf"));
    // "@user" is split: "@" stays in the plain RTL part, "user" is an isolated LTR run.
    assert.ok(iso.includes("user"));
    assert.ok(runs.some((r) => !r.iso && r.text.includes("@")));
  });

  test("plain English without RTL returns one non-isolated run", () => {
    assert.deepEqual(isolateRuns("Just English here."), [{ text: "Just English here.", iso: false }]);
  });

  test("a model name and a code path in a Hebrew sentence keep the full stop outside the run", () => {
    const runs = isolateRuns("הרצתי את packages/agent/src/tools.ts עם qwen3-coder.");
    assert.deepEqual(runs.filter((r) => r.iso).map((r) => r.text), ["packages/agent/src/tools.ts", "qwen3-coder"]);
    assert.equal(runs.at(-1)!.text, ".");
    assert.equal(runs.at(-1)!.iso, false);
    assert.equal(runs.map((r) => r.text).join(""), "הרצתי את packages/agent/src/tools.ts עם qwen3-coder.");
  });
});

describe("textDir", () => {
  test("a user message's direction comes from its first letter, not from a path or code", () => {
    assert.equal(textDir("src/app.ts נשמר"), "ltr");
    assert.equal(textDir("`src/app.ts` נשמר"), "rtl");
    assert.equal(textDir("תריץ את Claude Opus"), "rtl");
    assert.equal(textDir("12:30"), "auto");
  });
});

describe("needsAutoDir", () => {
  test("text boxes without a dir get dir=auto; others keep theirs", () => {
    assert.equal(needsAutoDir({ tagName: "TEXTAREA" }), true);
    assert.equal(needsAutoDir({ tagName: "INPUT", type: "" }), true);
    assert.equal(needsAutoDir({ tagName: "INPUT", type: "search" }), true);
    assert.equal(needsAutoDir({ tagName: "INPUT", type: "checkbox" }), false);
    assert.equal(needsAutoDir({ tagName: "INPUT", type: "number" }), false);
    assert.equal(needsAutoDir({ tagName: "TEXTAREA", dir: "ltr" }), false);
    assert.equal(needsAutoDir({ tagName: "DIV", editable: true }), true);
    assert.equal(needsAutoDir({ tagName: "DIV" }), false);
  });
});