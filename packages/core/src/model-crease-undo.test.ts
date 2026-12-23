import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../../../plugins/model-editor/ui/editor.js", import.meta.url), "utf8");

/** One top-level function of the page (the page itself needs a browser; `snap` and `apply` do not). */
function pageFunction(name: string): string {
  const found = new RegExp(`^function ${name}\\(.*?^}$`, "ms").exec(source);
  assert.ok(found, name);
  return found[0];
}

test("3D editor: undo takes back a crease", () => {
  const vec = { clone: () => vec, copy: () => undefined };
  const part: Record<string, unknown> = { userData: {}, position: vec, quaternion: vec, scale: vec, visible: true, isMesh: false };
  const model = { traverse: (fn: (o: unknown) => void) => [model, part].forEach(fn), children: [part] };
  part.parent = model;
  const nothing = () => undefined;
  const { snap, apply } = new Function("model", "matOf", "rest", "bones", "restoreBonePreview", "rebuild", "setBones", "showTime", "choose", "chosen", "stats", "edging", "showEdges", `${pageFunction("snap")}\n${pageFunction("apply")}\nreturn { snap, apply };`)(
    model, nothing, new Map(), [], nothing, nothing, nothing, nothing, nothing, null, nothing, false, nothing,
  ) as { snap: () => unknown; apply: (s: unknown) => void };
  const userData = part.userData as { kesherCreases?: unknown };

  const before = snap();
  userData.kesherCreases = { keys: ["0|1"], n: 8, idx: 36 };
  const creased = snap();
  apply(before);
  assert.equal(userData.kesherCreases, undefined);
  apply(creased);
  assert.deepEqual(userData.kesherCreases, { keys: ["0|1"], n: 8, idx: 36 });
});
