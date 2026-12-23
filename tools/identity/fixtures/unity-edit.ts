/** Golden fixtures of the Unity tools that write, for tests/games_unity_edit.rs (K138): the C# sent, the answers and the files. */
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unityAssetWriteTools } from "../../../packages/core/src/unity-asset-write.js";
import { unityProBuilderTools } from "../../../packages/core/src/unity-probuilder-tool.js";
import { beforeCs, hierarchyCs, parseSceneChanges, unityEditTools } from "../../../packages/core/src/unity-edit-tools.js";
import { writeGolden } from "../golden.mjs";

const png = [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1, 2, 3];
const webp = [...Buffer.from("RIFF0000WEBPxx")];
const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const source = mkdtempSync(join(tmpdir(), "unity-src-"));
writeFileSync(join(source, "Wall (old).png"), Buffer.from(png));
writeFileSync(join(source, "no.png"), "words");

function files(dir: string, at = ""): Array<[string, string]> {
  return readdirSync(join(dir, at)).sort().flatMap((n) => {
    const rel = at ? `${at}/${n}` : n;
    return statSync(join(dir, rel)).isDirectory() ? files(dir, rel) : [[rel, readFileSync(join(dir, rel)).toString("base64")] as [string, string]];
  });
}

const cases: unknown[] = [{ fn: "setup", png, webp, id: ID }];
let said = "";
async function run(tool: string, input: Record<string, unknown>, o: { answer?: string; chosen?: boolean } = {}) {
  const project = mkdtempSync(join(tmpdir(), "unity-"));
  mkdirSync(join(project, "Assets/Art"), { recursive: true });
  writeFileSync(join(project, "Assets/Art/old.png"), Buffer.from(png));
  writeFileSync(join(project, "Assets/notes.txt"), "x");
  const cs: string[] = [];
  const chosen = o.chosen !== false;
  const d = {
    project: () => (chosen ? project : undefined),
    need: () => {
      if (!chosen) throw new Error("No Unity project is chosen yet. Tell the user to press + → Project in the message box and pick the Unity project folder (or Create → Unity → Add a project), or make a new one there (New project).");
    },
    evalCs: async (code: string) => {
      cs.push(code);
      return code.includes("Unity.ProBuilder") && code.startsWith("return System.Type") ? (o.answer ?? "installed") : (o.answer ?? "done");
    },
    readAsset: async (id: string) => (id === ID ? { data: new Uint8Array(png), mimeType: "image/png" } : undefined),
  };
  const all = [...unityAssetWriteTools(d.project, d.need), ...unityProBuilderTools(d), ...unityEditTools(d)];
  const t = all.find((x) => x.spec.name === tool)!;
  const real = JSON.parse(JSON.stringify(input).replaceAll("@SRC@", source)) as Record<string, unknown>;
  try {
    said = (await t.run(real, { recordChange: () => undefined } as never)).output;
  } catch (e) {
    said = (e as Error).message;
  }
  const asks = t.askFirst?.(real) as string | undefined;
  cases.push({ fn: "run", tool, input, chosen, ...(o.answer !== undefined ? { answer: o.answer } : {}), said: said.replaceAll(source, "@SRC@"), ...(asks ? { asks } : {}), cs, files: files(project) });
  rmSync(project, { recursive: true, force: true });
}

const asset = (file: unknown, more: Record<string, unknown> = { text: "hello" }) => run("unity_asset_write", { file, ...more });
for (const file of ["Assets/Art/wall.png", "Assets/New/Deep/a.cs", "Assets\\New\\b.mat", "Assets/Art/old.png", "Assets/a.meta", "Assets/a?.txt", "../x", "/etc/x", "C:/x", "Library/x", "Assets/", "Assets/x/", "Assets/notes.txt/x.png", "", "Assets/Image.JPG", "Assets/Art/א.txt"]) await asset(file);
await asset("Assets/b.bin", { base64: " aGVsbG8=\n" });
await asset("Assets/b.bin", { base64: "!!" });
await asset("Assets/b.bin", {});
await asset("Assets/b.bin", { text: "a", base64: "aa" });
await run("unity_asset_write", { file: "Assets/x", text: "" }, { chosen: false });

const shapes = [{ shape: "cube" }, { shape: "stair", name: "  Big \"stairs\"/שלום!  ", position: [1.23456, -2, 5000], size: [2, 3, 0.001], steps: 99, yaw: -90.5 }, { shape: "cylinder", size: [3, 2, 1], yaw: "45" }, { shape: "prism", position: [1], steps: "x", name: 7 }];
for (const input of [{ action: "create", shapes }, { action: "create", parent: "Level/Grey box", shapes: [shapes[0]] }, { action: "create", shapes: [] }, { action: "create", shapes: [{ shape: "ball" }] }, { action: "create", shapes: Array(51).fill({ shape: "cube" }) }, { action: "extrude", target: " #-12 ", facing: "up" }, { action: "extrude", target: "A/B", facing: "back", distance: -0.0004 }, { action: "extrude", target: "A", facing: "left", distance: -99 }, { action: "extrude", target: "", facing: "up" }, { action: "extrude", target: "a", facing: "sideways" }, { action: "describe" }, { action: "melt" }]) await run("unity_probuilder", input);
await run("unity_probuilder", { action: "describe" }, { answer: "missing\n" });
await run("unity_probuilder", { action: "describe" }, { answer: "Unity did not run it." });

for (const input of [{ object: " #-1234 " }, { object: "Level/\"Door\"", component: "Rigidbody" }, { object: "a", component: "bad name" }, { object: "a", limit: 999 }, { object: "a", limit: "7.5" }, { object: "a", limit: "" }, { object: "" }, { object: 12 }]) await run("unity_inspect_object", input);

const changes = [
  { object: "#1", action: "move", value: [1, 2.5, -3e-7], space: "world" },
  { object: "A/B", action: "rotate", value: [0, 90, 0] },
  { object: "#1", action: "scale", value: [2, 2, 2], space: "world" },
  { object: "#1", action: "rename", value: "  New \\ name  " },
  { object: "#2", action: "reparent", value: "A/B" },
  { object: "#3", action: "reparent", value: "  " },
  { object: "#4", action: "delete" },
  { object: "A/B", action: "set_active", value: false },
  { object: "#5", action: "set_property", component: "Rigidbody", property: "m_Mass", value: 2.5 },
  { object: "#5", action: "set_property", component: "GameObject", property: "m_IsActive", value: true },
  { object: "#5", action: "set_property", component: "A.B", property: "list[0].x", value: "Assets/a\n.mat" },
  { object: "#5", action: "set_property", component: "T", property: "p", value: [1, 2, 3, 4] },
];
for (const list of [changes, changes.slice(0, 1), [changes[6]], [], "x", Array(51).fill(changes[0]), [{ object: "", action: "move" }], [{ object: "a", action: "fly" }], [{ object: "a", action: "move", value: [1, 2] }], [{ object: "a", action: "rename", value: " " }], [{ object: "a", action: "reparent", value: 1 }], [{ object: "a", action: "set_active", value: "true" }], [{ object: "a", action: "set_property", component: "1", property: "p", value: 1 }], [{ object: "a", action: "set_property", component: "T", property: "p p", value: 1 }], [{ object: "a", action: "set_property", component: "T", property: "p", value: {} }]]) await run("unity_modify_scene", { changes: list });

for (const input of [{ file: "Assets/Art/old.png" }, { file: "Assets/Art/old.png", filter: "point", compression: "none", pixels_per_unit: 16.4 }, { file: "Assets/Art/none.png" }, { file: "Assets/notes.txt" }, { file: "Assets/../../x.png" }, { file: ID, name: "Hero.v2!.png" }, { file: ID }, { file: "@SRC@/Wall (old).png" }, { file: "@SRC@/no.png" }, { file: "@SRC@/gone.png" }, { file: "0f8fad5b-d9cb-469f-a165-708677289999" }, { file: "relative.png" }, { file: "" }]) await run("unity_import_sprite", input);
await run("unity_import_sprite", { file: ID }, { answer: "C# failed: nope" });

for (const input of [
  { name: "Rusty Metal!", maps: { albedo: ID, normal: "Assets/Art/old.png", roughness: "@SRC@/Wall (old).png" }, apply_to: ["#1", " Level/Door ", ""] },
  { name: "", maps: { smoothness: ID, metallic: ID, ao: ID }, apply_to: ["selection"] },
  { name: "a", maps: { albedo: ID, gloss: ID } },
  { name: "a", maps: { roughness: ID, smoothness: ID } },
  { name: "a", maps: {} },
  { name: "a", maps: { albedo: ID }, apply_to: "selection" },
  { name: "a", maps: { albedo: ID, normal: "Assets/none.png" } },
  { name: "a", maps: { albedo: ID }, apply_to: ["a", "b"] },
]) await run("unity_create_pbr_material", input);

cases.push({ fn: "hierarchy", depth: 3, filter: "DoOr \"x\"", root: "#-5", limit: 200, out: hierarchyCs({ depth: 3, filter: "DoOr \"x\"", root: "#-5", limit: 200 }) });
cases.push({ fn: "before", changes, out: beforeCs(parseSceneChanges(changes) as never) });
rmSync(source, { recursive: true, force: true });
writeGolden("games-unity-edit", cases);
console.log(cases.length);
