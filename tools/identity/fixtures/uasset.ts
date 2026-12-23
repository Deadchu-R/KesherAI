/** Golden fixtures of the Unreal package header reader, for tests/games_uasset.rs (K-G5). */
import { headerBytesNeeded, packageFileOf, packageNameOf, parseUassetHeader, uassetSummary } from "../../../packages/core/src/uasset.js";
import { EDITOR_ONLY, build, doorSpec } from "../../../packages/core/src/uasset-fake.test.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (name: string, bytes: Uint8Array) => {
  const header = parseUassetHeader(bytes);
  cases.push({ fn: "header", name, hex: Buffer.from(bytes).toString("hex"), needed: headerBytesNeeded(bytes) ?? null, header, summary: uassetSummary(header, "BP_Door.uasset") });
};

const versions: Array<[number, number, number]> = [[-7, 522, 0], [-8, 522, 1004], [-8, 522, 1008], [-8, 522, 1012], [-9, 522, 1017], [-9, 522, 1018], [-7, 517, 0], [-7, 504, 0]];
for (const [legacy, ue4, ue5] of versions) add(`door ${legacy} ${ue4} ${ue5}`, build(doorSpec(legacy, ue4, ue5)));
add("newer engine", build(doorSpec(-9, 522, 1030)));
add("unversioned", build(doorSpec(-8, 522, 1012, { unversioned: true, flags: (EDITOR_ONLY | 0x2000) >>> 0 })));
add("level", build(doorSpec(-8, 522, 1012, { flags: 0x00020000, names: ["/Script/CoreUObject", "/Script/Engine", "Class", "Package", "World", "Level", "Actor", "L_Main", "PersistentLevel", "/Game/Props/SM_Door", "StaticMesh", "SM_Door", "/Game/Audio/S_Creak", "x"] })));
add("utf16 names", build(doorSpec(-8, 522, 1012, { names: ["/Script/CoreUObject", "/Script/Engine", "Class", "Package", "Blueprint", "BlueprintGeneratedClass", "Actor", "דלת", "דלת_C", "/Game/Props/SM_Door", "StaticMesh", "SM_Door", "/Game/Audio/S_Creak", "Default__x"] })));
add("empty", new Uint8Array(0));
add("not a package", new TextEncoder().encode("hello, this is not a package"));

const whole = build(doorSpec(-8, 522, 1012));
for (let n = 4; n < whole.length; n += 37) add(`cut at ${n}`, whole.slice(0, n));
let seed = 7;
const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
for (let i = 0; i < 40; i++) {
  const bytes = whole.slice();
  for (let k = 0; k <= i % 3; k++) bytes[8 + (next() % (bytes.length - 8))] = next() % 256;
  add(`corrupt ${i}`, bytes);
}
for (const path of ["Content/BP/BP_Door.uasset", "Content/Maps/L.umap", "Content/x.txt", "Plugins/P/Content/a.uasset", "a.uasset"]) cases.push({ fn: "name", path, out: packageNameOf(path) ?? null });
for (const pkg of ["/Game/BP/BP_Door", "/Script/Engine", "/Game/", "x"]) cases.push({ fn: "file", pkg, out: packageFileOf(pkg) ?? null });
writeGolden("games-uasset", cases);
console.log(`${cases.length} cases`);
