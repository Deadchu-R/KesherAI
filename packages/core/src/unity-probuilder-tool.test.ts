import { test } from "node:test";
import assert from "node:assert/strict";
import { parseScenePreview } from "@kesher/shared";
import { parseProBuilder, probuilderCreateCs, probuilderDescribeCs, probuilderDiff, probuilderExtrudeCs, unityProBuilderTools, PROBUILDER_MISSING, type PbPlan } from "./unity-probuilder-tool.js";

test("create is checked and given defaults", () => {
  const p = parseProBuilder({ action: "create", shapes: [{ shape: "stair", size: [2, 3, 4], steps: 99 }, { shape: "cube", name: "A\"b" }] }) as Extract<PbPlan, { action: "create" }>;
  assert.equal(p.parent, "ProBuilder");
  assert.equal(p.shapes[0]!.steps, 40, "steps are capped");
  assert.equal(p.shapes[1]!.name, "A_b", "names lose quotes");
  assert.deepEqual(p.shapes[1]!.size, [1, 1, 1]);
  assert.match(parseProBuilder({ action: "create", shapes: [{ shape: "sphere" }] }) as string, /shape is one of/);
  assert.match(parseProBuilder({ action: "create" }) as string, /give shapes/);
  assert.match(parseProBuilder({ action: "create", shapes: Array.from({ length: 51 }, () => ({ shape: "cube" })) }) as string, /At most 50/);
  assert.match(parseProBuilder({ action: "nope" }) as string, /create, extrude or describe/);
});

test("extrude needs a target, a direction and a distance", () => {
  assert.match(parseProBuilder({ action: "extrude", facing: "up" }) as string, /target/);
  assert.match(parseProBuilder({ action: "extrude", target: "A", facing: "north" }) as string, /facing is one of/);
  assert.match(parseProBuilder({ action: "extrude", target: "A", facing: "up", distance: 0 }) as string, /not 0/);
  assert.deepEqual(parseProBuilder({ action: "extrude", target: "A", facing: "up", distance: 999 }), { action: "extrude", target: "A", facing: "up", distance: 50 });
});

test("C#: one Undo group, registered objects, ProBuilder named only in the script", () => {
  const plan = parseProBuilder({ action: "create", parent: "Room", shapes: [{ shape: "cylinder", size: [2, 4, 2], position: [1, 0, 1] }, { shape: "stair", steps: 6 }] }) as Extract<PbPlan, { action: "create" }>;
  const cs = probuilderCreateCs(plan);
  assert.match(cs, /CollapseUndoOperations\(group\)/);
  assert.match(cs, /RegisterCreatedObjectUndo\(go/);
  assert.match(cs, /GenerateCylinder\(UnityEngine\.ProBuilder\.PivotLocation\.Center, 16, 1f, 4f/);
  assert.match(cs, /GenerateStair\(.*, 6, true\)/);
  assert.match(cs, /localPosition = new UnityEngine\.Vector3\(1f, 2f, 1f\)/, "position is the bottom: y moves up by half the height");
  assert.match(cs, /ToMesh\(\); pb\.Refresh\(\)/);
  const ex = probuilderExtrudeCs({ action: "extrude", target: "Room/Wall", facing: "front", distance: 2 });
  assert.match(ex, /RecordObject\(pb/);
  assert.match(ex, /Vector3\(0f, 0f, 1f\)/);
  assert.match(ex, /ExtrudeElements\.Extrude\(pb, hit, UnityEngine\.ProBuilder\.ExtrudeMethod\.FaceNormal, 2f\)/);
  assert.match(probuilderDescribeCs(), /faceCount/);
});

test("the approval card lists what is added or changed", async () => {
  const c = parseScenePreview(await tools()[0]!.preview!({ action: "create", shapes: [{ shape: "cube", name: "Box" }] }));
  assert.deepEqual(c?.diff.objects.map((o) => [o.kind, o.name]), [["added", "ProBuilder/Box"]]);
  const d = probuilderDiff({ action: "extrude", target: "A", facing: "up", distance: 1 });
  assert.equal(d.objects[0]!.kind, "changed");
});

const calls: string[] = [];
function tools(answer = "installed") {
  return unityProBuilderTools({ project: () => "/p", need: () => {}, evalCs: async (code) => { calls.push(code); return code.startsWith("return System.Type") ? answer : "done"; } });
}

test("run: says so when ProBuilder is missing, otherwise runs the script", async () => {
  calls.length = 0;
  const r = await tools("missing")[0]!.run({ action: "describe" }, {} as never);
  assert.equal(r.output, PROBUILDER_MISSING);
  assert.equal(calls.length, 1, "nothing but the probe ran");
  const ok = await tools()[0]!.run({ action: "extrude", target: "A", facing: "up", distance: 1 }, {} as never);
  assert.equal(ok.output, "done");
  const closed = await tools("Unity did not run it: closed")[0]!.run({ action: "describe" }, {} as never);
  assert.match(closed.output, /^Unity did not run it/);
});
