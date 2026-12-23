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

test("3D editor: a part with a smoothing modifier is not creased (the names would not fit its first shape)", () => {
  const handler = /^\$\("creaseBtn"\)\.onclick = .*?^};$/ms.exec(source);
  assert.ok(handler);
  const mesh = {};
  const said: string[] = [];
  let changed = 0;
  const click = (levels: number) => {
    const button: { onclick?: () => void } = {};
    new Function("$", "edgePick", "subdState", "msg", "T", "remember", "creasesOf", "setCreases", "showEdges", handler[0])(
      () => button, { mesh, keys: new Set(["0|1"]) }, new Map([[mesh, { levels }]]), (m: string) => said.push(m), (_k: string, en: string) => en,
      () => undefined, () => new Set(), () => changed++, () => undefined,
    );
    button.onclick!();
  };
  click(1);
  assert.equal(changed, 0);
  assert.match(said.at(-1)!, /modifier/);
  click(0);
  assert.equal(changed, 1);
});
