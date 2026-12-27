import assert from "node:assert/strict";
import { test } from "node:test";
import { isGraphFile, parseGraphFile, type BpDoc } from "@kesher/shared";
import { codeFileFromResult } from "./code-surface";
import { BUILT_IN, buildSurfaces, openTarget } from "./surfaces";
import { blueprintExport, comparable, fileChange, graphEngine, graphFileFromResult, graphTitle } from "./blueprint-surface";

const doc: BpDoc = {
  path: "/Game/BP/BP_Door.BP_Door",
  name: "BP_Door",
  variables: [{ name: "IsOpen", type: "bool" }],
  graphs: [{ name: "EventGraph", kind: "event", nodes: [{ id: "a", title: "Event BeginPlay", class: "K2Node_Event", x: 0, y: 0, pins: [{ name: "then", dir: "out", type: "exec" }] }] }],
};

test("the Blueprint text export reads back as the same graph file", () => {
  const file = blueprintExport(doc);
  assert.equal(file.name, "BP_Door.blueprint");
  assert.ok(file.text.includes("\n  "), "indented, one field a line");
  assert.ok(isGraphFile(file.name));
  const back = parseGraphFile(file.name, `\uFEFF${file.text}`)!;
  assert.deepEqual(blueprintExport(back), file);
  assert.equal(graphTitle(`out/${file.name}`), "BP_Door");
  assert.equal(graphEngine(back.path), "unreal");
  assert.equal(graphEngine("Assets/Graphs/Door.asset"), "unity");
});

test("an exported Blueprint opens from a tool result and compares with another export", () => {
  assert.equal(graphFileFromResult("write_file", true, "Created out/BP_Door.blueprint (30 lines).")?.path, "out/BP_Door.blueprint");
  assert.deepEqual(comparable("a.blueprint", ["a.blueprint", "b.blueprint", "package.json"]), ["b.blueprint"]);
  const newer = structuredClone(doc);
  newer.graphs[0]!.nodes.push({ id: "b", title: "Delay", class: "K2Node_CallFunction", x: 200, y: 0, pins: [] });
  const change = fileChange("new.blueprint", blueprintExport(doc).text, blueprintExport(newer).text)!;
  assert.deepEqual(change.added.map((n) => n.id), ["b"]);
  assert.equal(change.kind, "unreal");
  for (const bad of ["{}", "not json", "[1]"]) assert.equal(parseGraphFile("x.blueprint", bad), undefined, bad);
  assert.equal(isGraphFile("package.json"), false);
});

test("an exported Blueprint opens in the visual-script surface, not the code panel", () => {
  const list = buildSurfaces(BUILT_IN, { parts: [], pluginPages: [], pluginSurfaces: [] });
  const opens = (name: string) => {
    const t = openTarget(BUILT_IN, list, name);
    return t && "surface" in t ? t.surface.id : undefined;
  };
  assert.equal(opens("out/BP_Door.blueprint"), "blueprint");
  assert.equal(opens("package.json"), "code");
  assert.equal(codeFileFromResult("write_file", true, "Created out/BP_Door.blueprint (30 lines)."), undefined);
});
