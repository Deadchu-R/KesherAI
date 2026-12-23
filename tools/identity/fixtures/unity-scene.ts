/** Golden fixtures of the Unity scene reader with placed prefabs expanded, for tests/games_unity_scene.rs (K-G6). */
import { prefabSources } from "../../../packages/core/src/unity-prefabs.js";
import { readUnityScene, worldPlaces } from "../../../packages/core/src/unity-scene.js";
import { writeGolden } from "../golden.mjs";

const g = (c: string) => c.repeat(32);
const [CHAIR, LEG, LOOP, BOX, UI, OLD] = [g("a"), g("b"), g("c"), g("d"), g("e"), g("f")];
const file = (...docs: string[][]) => ["%YAML 1.1", "%TAG !u! tag:unity3d.com,2011:", ...docs.flat(), ""].join("\n");
const go = (id: string, name: string, comps: string[], more: string[] = []) => [`--- !u!1 &${id}`, "GameObject:", "  m_Component:", ...comps.map((c) => `  - component: {fileID: ${c}}`), `  m_Name: ${name}`, ...more];
const tf = (id: string, obj: string, father: string, pos = "{x: 0, y: 0, z: 0}", kids: string[] = []) => [`--- !u!4 &${id}`, "Transform:", `  m_GameObject: {fileID: ${obj}}`, "  m_LocalRotation: {x: 0, y: 0, z: 0, w: 1}", `  m_LocalPosition: ${pos}`, "  m_LocalScale: {x: 1, y: 1, z: 1}", ...(kids.length ? ["  m_Children:", ...kids.map((k) => `  - {fileID: ${k}}`)] : ["  m_Children: []"]), `  m_Father: {fileID: ${father}}`];
const mod = (id: string, guid: string, path: string, value: string, ref = "{fileID: 0}") => [`    - target: {fileID: ${id}, guid: ${guid}, type: 3}`, `      propertyPath: ${path}`, `      value: ${value}`, `      objectReference: ${ref}`];
const inst = (id: string, guid: string, parent: string, mods: string[][] = [], key = "m_SourcePrefab") => [`--- !u!1001 &${id}`, "PrefabInstance:", "  m_Modification:", `    m_TransformParent: {fileID: ${parent}}`, "    m_Modifications:", ...mods.flat(), "    m_RemovedComponents: []", `  ${key}: {fileID: 100100000, guid: ${guid}, type: 3}`];
const stripped = (cls: string, id: string, source: string, guid: string, pi: string) => [`--- !u!${cls} &${id} stripped`, "Thing:", `  m_CorrespondingSourceObject: {fileID: ${source}, guid: ${guid}, type: 3}`, `  m_PrefabInstance: {fileID: ${pi}}`];

const leg = file(go("10", "Leg", ["11", "12"]), tf("11", "10", "0"), ["--- !u!33 &12", "MeshFilter:", "  m_GameObject: {fileID: 10}", "  m_Mesh: {fileID: 10206, guid: 0000000000000000e000000000000000, type: 0}"]);
const chair = file(
  go("100", "Chair", ["101", "102"]),
  tf("101", "100", "0", "{x: 9, y: 9, z: 9}", ["201"]),
  ["--- !u!212 &102", "SpriteRenderer:", "  m_GameObject: {fileID: 100}", "  m_Sprite: {fileID: 21300000, guid: 11111111111111111111111111111111, type: 3}", "  m_Color: {r: 1, g: 1, b: 1, a: 1}", "  m_SortingOrder: 0"],
  go("200", "Seat", ["201"]),
  tf("201", "200", "101", "{x: 0, y: 1, z: 0}"),
  inst("500", LEG, "201", [mod("11", LEG, "m_LocalPosition.y", "-0.5"), mod("10", LEG, "m_Name", "FrontLeg")]),
);
const loop = file(go("1", "Loop", ["2"]), tf("2", "1", "0"), inst("3", LOOP, "2"));
const old = file(go("1", "Old", ["2"]), tf("2", "1", "0"));
const ui = file(go("10", "Panel", ["11", "12"]), ["--- !u!224 &11", "RectTransform:", "  m_GameObject: {fileID: 10}", "  m_Father: {fileID: 0}", "  m_AnchorMin: {x: 0.5, y: 0.5}", "  m_AnchorMax: {x: 0.5, y: 0.5}", "  m_AnchoredPosition: {x: 0, y: 0}", "  m_SizeDelta: {x: 300, y: 80}"], ["--- !u!114 &12", "MonoBehaviour:", "  m_GameObject: {fileID: 10}", "  m_Enabled: 1", "  m_FontData:", "    m_FontSize: 14", "  m_Text: Start"]);
const boxes = ["0", "1", "2", "3", "4", "5", "6", "7"].map((n) => g(n));
const chain = new Map(boxes.map((guid, i) => [guid, file(go("1", `Level${i}`, ["2"]), tf("2", "1", "0"), ...(i + 1 < boxes.length ? [inst("3", boxes[i + 1]!, "2")] : []))]));

const scenes: Array<[string, string, Array<[string, string]>]> = [
  ["one placed prefab with overrides, a nested one, stand-ins and additions", file(
    go("10", "Room", ["11"]),
    tf("11", "10", "0"),
    inst("900", CHAIR, "11", [
      mod("101", CHAIR, "m_LocalPosition.x", "4"), mod("101", CHAIR, "m_LocalPosition.y", "0"), mod("101", CHAIR, "m_LocalScale.z", "2.5"),
      mod("100", CHAIR, "m_Name", '"\\u05DB\\u05D9\\u05E1\\u05D0 big"'), mod("200", CHAIR, "m_Name", "'it''s a seat'"), mod("200", CHAIR, "m_IsActive", "0"),
      mod("102", CHAIR, "m_Color.a", "0.5"), mod("102", CHAIR, "m_Sprite", "", "{fileID: 21300002, guid: 22222222222222222222222222222222, type: 3}"),
      mod("101", CHAIR, "m_Children.Array.data[0]", "0"), mod("101", CHAIR, "m_Children", "7"), mod("101", CHAIR, "m_NoSuch.x", "1"),
    ]),
    stripped("4", "950", "201", CHAIR, "900"),
    go("300", "Cushion", ["301"]),
    tf("301", "300", "950", "{x: 0, y: 0.5, z: 0}"),
    stripped("1", "960", "200", CHAIR, "900"),
    ["--- !u!65 &302", "BoxCollider:", "  m_GameObject: {fileID: 960}"],
  ), [[CHAIR, chair], [LEG, leg]]],
  ["two instances of one prefab", file(inst("1", LEG, "0", [mod("11", LEG, "m_LocalPosition.x", "1")]), inst("2", LEG, "0", [mod("11", LEG, "m_LocalPosition.x", "2")])), [[LEG, leg]]],
  ["a prefab inside itself", file(inst("7", LOOP, "0")), [[LOOP, loop]]],
  ["deeper than six", file(inst("7", boxes[0]!, "0")), [...chain]],
  ["a missing prefab stays a placeholder", file(inst("8", BOX, "0", [mod("5", BOX, "m_LocalPosition.x", "3"), mod("6", BOX, "m_Name", "Model")])), [[LEG, leg]]],
  ["the older key", file(inst("9", OLD, "0", [mod("2", OLD, "m_LocalPosition.z", "6")], "m_ParentPrefab")), [[OLD, old]]],
  ["UI from a prefab under a canvas", file(go("20", "Canvas", ["21", "22"]), ["--- !u!224 &21", "RectTransform:", "  m_GameObject: {fileID: 20}", "  m_Father: {fileID: 0}"], ["--- !u!223 &22", "Canvas:", "  m_GameObject: {fileID: 20}", "  m_RenderMode: 0"], inst("30", UI, "21", [mod("12", UI, "m_Text", "\"Play now\""), mod("12", UI, "m_FontData.m_FontSize", "40"), mod("11", UI, "m_AnchoredPosition.y", "-100")])), [[UI, ui]]],
  ["no prefab files given", file(inst("900", CHAIR, "0", [mod("101", CHAIR, "m_LocalPosition.x", "4")])), []],
];

const cases: unknown[] = scenes.map(([name, text, prefabs]) => {
  const objects = readUnityScene(text, new Map(prefabs));
  return { fn: "scene", name, text, prefabs: Object.fromEntries(prefabs), objects, world: Object.fromEntries(worldPlaces(objects)) };
});
for (const text of [chair, scenes[0]![1], "", "m_ParentPrefab: {fileID: -1,  guid: 0123456789abcdef0123456789abcdef}\nm_SourcePrefab: {fileID: 1, guid: XYZ}"]) cases.push({ fn: "sources", text, out: prefabSources(text) });
writeGolden("games-unity-scene", cases);
console.log(cases.map((c) => (c as { objects?: unknown[] }).objects?.length ?? "-").join(" "));
