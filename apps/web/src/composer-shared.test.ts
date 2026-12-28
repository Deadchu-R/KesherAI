import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { appendDictation, appendLine } from "./Composer";

// flake-scan-ok: a relative specifier, resolved from this file (not an absolute path)
const src = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("inserted text goes on its own line, dictated words after what is written", () => {
  assert.equal(appendLine("", "a"), "a");
  assert.equal(appendLine("x", "a"), "x\na");
  assert.equal(appendLine("x\n", "a"), "x\na");
  assert.equal(appendDictation("", "a"), "a");
  assert.equal(appendDictation("x \n", "a"), "x a");
});

test("an open chat, a new chat (and the start screen) and the code start write in the one shared composer", () => {
  for (const file of ["./pages/Conversation.tsx", "./Home.tsx", "./pages/CodeHome.tsx"]) {
    assert.match(src(file), /<Composer\b/, `${file} does not use Composer`);
    assert.doesNotMatch(src(file), /<PromptTextarea\b|<ComposerBar\b/, `${file} builds its own message box again`);
  }
});

test("the tools under the box are one line, and the thread cannot be scrolled below the box", () => {
  const css = src("./styles.css");
  assert.match(css, /\n\.box-bar \{ display: flex; flex-wrap: nowrap;/);
  assert.doesNotMatch(css, /\.box-bar[^{}]*\{[^{}]*flex-wrap: wrap/);
  // Without it the screen reader's headings (absolute) escape the thread's scroller and lengthen the whole page.
  assert.match(css, /\n\.chat \{ position: relative;/);
  // The model, the microphone and send come after the space; the rest is inside "⋯".
  assert.match(src("./ComposerBar.tsx"), /<More>[\s\S]*<WebToggle[\s\S]*<\/More>[\s\S]*className="grow"[\s\S]*<ModelMenu[\s\S]*<Mic /);
});

test("Fast is only the model list's first entry: a tap toggles it, and the model button shows ⚡ while on", () => {
  assert.doesNotMatch(src("./ComposerBar.tsx"), /fast-chip|gate\.onChange/);
  const menu = src("./ModelMenu.tsx");
  assert.match(menu, /gate\.onChange\(!gate\.on\)/);
  assert.match(menu, /e\.usable \|\| gate\.on \?/);
  assert.match(menu, /gate\?\.on && <span className="model-chip-gate"[^>]*>⚡/);
});
