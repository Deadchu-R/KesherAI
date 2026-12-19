import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { isolateRuns } from "./bidi.js";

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

  test("brackets around a path stay outside the isolated run, so they mirror with the Hebrew sentence", () => {
    const runs = isolateRuns("שמרתי את הקובץ (docs/WORK_LIST.md) ואת [C:\\Models\\a.gguf].");
    assert.deepEqual(runs, [
      { text: "שמרתי את הקובץ (", iso: false },
      { text: "docs/WORK_LIST.md", iso: true },
      { text: ") ואת [", iso: false },
      { text: "C:\\Models\\a.gguf", iso: true },
      { text: "].", iso: false },
    ]);
  });

  test("plain English without RTL returns one non-isolated run", () => {
    assert.deepEqual(isolateRuns("Just English here."), [{ text: "Just English here.", iso: false }]);
  });
});