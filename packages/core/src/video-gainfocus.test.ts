import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../../../plugins/video-editor/ui/editor.js", import.meta.url), "utf8");

test("video editor: an arrow key on the gain line keeps the keyboard on that clip's line", () => {
  const found = /^ {4}h\.onkeydown = .*?^ {4}};$/ms.exec(source);
  assert.ok(found);
  const focused: string[] = [];
  const h: { onkeydown?: (e: unknown) => void } = {};
  // render() draws the timeline anew, so the line that had the keyboard is gone.
  let drawn = 0;
  const $ = (id: string) => {
    assert.equal(id, "sounds");
    return { children: [0, 1].map((i) => ({ querySelector: () => ({ focus: () => focused.push(`${drawn}:${i}`) }) })) };
  };
  new Function("h", "c", "i", "$", "remember", "set", "done", found[0])(h, { vol: 1 }, 1, $, () => undefined, () => undefined, () => drawn++);
  h.onkeydown!({ key: "ArrowDown", preventDefault: () => undefined, stopPropagation: () => undefined });
  assert.deepEqual(focused, ["1:1"]);
});
