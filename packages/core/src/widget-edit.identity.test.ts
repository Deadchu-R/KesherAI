import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { stringifyInSlices } from "./json-slices.js";
import { parseOps } from "./unreal-bridge.js";
import { cleanWidgetOps, expandStyle, linearColor, widgetOutline, widgetPrompt, type WidgetNode } from "./widget-edit.js";

type Obj = Record<string, unknown>;

// The Rust side (tests/widget_edit.rs) reads the same lines. Made-up data only.
const trees: Array<WidgetNode | null> = [
  null,
  { name: "Root", class: "CanvasPanel" },
  {
    name: "Root", class: "CanvasPanel", props: { Visibility: "Visible", RenderOpacity: "1.0", bIsEnabled: "True" },
    children: [
      { name: "Title", class: "TextBlock", slot: { x: 0, y: 1.5, w: 900, h: 140, autoSize: true }, props: { Text: "שלום".repeat(30), Empty: "", RenderOpacity: 0.5 } },
      { name: "Box", class: "Border", slot: { Padding: "(Left=4)", autoSize: false }, props: { Visibility: "Collapsed", bIsEnabled: "False" }, children: [{ name: "Inner", class: "Button", slot: { Padding: "" }, props: { A: true, B: 3, C: null } as never }] },
    ],
  },
];

const colors: unknown[] = ["red", " Dark Gray ", "#ff8800", "0A0b0C", "#fff", "(R=1,G=0,B=0,A=1)", "(r=1)", "nope", "", null, 123456, true, ["red"]];

const styles: Obj[] = [
  { op: "style", widget: "T", text: "MY GAME", fontSize: 96, color: "orange", place: "top", size: [900, 140], offset: [0, 120], align: "center" },
  { op: "style", widget: "T", fontSize: "abc", color: "#123456", background: "blue", align: "RIGHT", padding: 8, visible: false },
  { op: "style", widget: "T", fontSize: 0.4, text: 12.5, place: "Bottom Right", size: ["10", "20.5"], offset: [10], visible: true },
  { op: "style", widget: "T", text: null, place: "fill", size: [1, 2], padding: "x" },
  { op: "style", widget: "T", offset: [5, "a"], size: [0, 10] },
  { op: "style", widget: "T", offset: 7, size: [1, 2, 3], place: "center", align: "left" },
  { op: "style", background: "(R=0.5)", padding: 1.25, align: 3 },
];
const classes: Array<[string, boolean, string]> = [["TextBlock", true, "CanvasPanel"], ["Button", false, "Border"], ["Border", true, ""], ["Image", false, "Button"], ["", false, ""]];

const classOf: Obj = { Box: "Border", Label: "TextBlock", Pic: "Image", Root: "CanvasPanel", Go: "Button" };
const parentClassOf: Obj = { Label: "Button", Box: "CanvasPanel", Pic: "CanvasPanel" };
const lists: Obj[][] = [
  [
    { op: "add", class: "CanvasPanel", name: "Top" }, { op: "add", class: "TextBlock", parent: "Top", name: "Head" },
    { op: "style", widget: "Head", text: "Hi", place: "top", color: "white" }, { op: "style", widget: "Label", text: "Go" }, { op: "style", widget: "Pic", place: "left" },
    { op: "remove", widget: "Pic" }, { op: "move", widget: "Label", parent: "Root", index: 0 },
  ],
  [
    { op: "set", widget: "Box", property: "BackgroundColor", value: "x" }, { op: "set", widget: "Box", property: " slot.Pos ", value: "1,2" },
    { op: "set", widget: "Label", property: "Color", value: "(R=1,G=1,B=1,A=1)" }, { op: "set", widget: "Label", property: "FontSize", value: 30 },
    { op: "set", widget: "Pic", property: "BrushColor", value: "y" }, { op: "set", widget: "Go", property: "ZOrder", value: "2" },
    { op: "set", widget: "Go", property: "position|slot.size", value: "no" }, { op: "set", widget: "Go", property: 5 }, { op: "set", property: "autosize", value: true },
  ],
];

const answers = [
  '<think>hm</think>```json\n{"ops":[{"op":"add","name":"A"},{"no":1},3],"note":"Added."}\n```',
  'Sure: {"ops":[]} trailing } text', '{"ops":{}}', "no json here", "{", '{"note":"only"}', '{"ops":[{"op":1}],"note":5}', '[{"op":"add"}]', 'a {"ops":[{"op":"x"}]} b {broken}',
];

const long = Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, parts: [i, i + 0.5, "שלום \"q\" \u0001"], deep: { a: { b: { c: i } } } }));
const values: unknown[] = [null, 1e21, -0.5, "x\ny", [], {}, [1, [2, [3]]], { id: "c", messages: long, n: null }, long];

async function build() {
  const cases: Array<{ fn: string; in: unknown; out: unknown }> = [];
  const attempt = (f: () => unknown) => {
    try {
      return f();
    } catch (e) {
      return { error: (e as Error).message };
    }
  };
  for (const root of trees) {
    cases.push({ fn: "outline", in: root, out: widgetOutline(root ?? undefined) });
    for (const selected of [null, "Title"]) cases.push({ fn: "prompt", in: { root, request: "make it blue", selected }, out: widgetPrompt(root ?? undefined, "make it blue", selected ?? undefined) });
  }
  for (const v of colors) cases.push({ fn: "color", in: v, out: linearColor(v) ?? null });
  for (const op of styles) for (const [cls, inCanvas, parentCls] of classes) cases.push({ fn: "style", in: { op, cls, inCanvas, parentCls }, out: expandStyle(op, cls, inCanvas, parentCls) });
  for (const ops of lists) {
    const cleaned = cleanWidgetOps(structuredClone(ops), (n) => classOf[n] as string | undefined, (n) => parentClassOf[n] as string | undefined);
    cases.push({ fn: "clean", in: { ops, classOf, parentClassOf }, out: cleaned });
  }
  for (const text of answers) cases.push({ fn: "parse", in: text, out: attempt(() => parseOps(text)) });
  for (const value of values) {
    let clock = 0;
    let yields = 0;
    const text = await stringifyInSlices(value, { now: () => ++clock, yieldNow: async () => void yields++ });
    cases.push({ fn: "slices", in: value, out: { text, yields } });
  }
  return cases;
}

test("widget_edit and json_slices match the TypeScript golden cases", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("widget_edit", cases);
  assert.deepEqual(readGolden("widget_edit").map((row) => JSON.stringify(row)), cases.map((row) => JSON.stringify(row)));
});
