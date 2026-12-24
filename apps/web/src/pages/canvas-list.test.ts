import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the canvas list has no static Excalidraw or editor import", () => {
  const source = readFileSync(new URL("./CanvasPage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /^\s*import\s+(?:[^"'();]*?\bfrom\s*)?["'](?:@excalidraw\/excalidraw\b|\.\/CanvasEditor\b)/m);
});
