/** The identity check of the routes of bytes, events and Godot scenes moved to kesherd (design D6). */
import { crc32, deflateRawSync } from "node:zlib";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify from "fastify";
import { askKesherdBytes, askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { fileRoutes } from "./routes/files.js";
import { godotSceneRoutes } from "./routes/godot-scene.js";
import { unitySceneRoutes } from "./routes/unity-scene.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

test("bytes and events pass through; anything but a 200 is left to the app", async () => {
  const events: Array<[string, unknown]> = [];
  const answer = (status: number): typeof fetch => async () => new Response("abc", { status, headers: { "content-type": "application/octet-stream", "content-length": "3", "x-kesher-events": encodeURIComponent(JSON.stringify([["saved", { id: "א" }]])) } });
  const options = (status: number): KesherdPortOptions => ({ enabled: true, target: { url: "http://127.0.0.1:1", token: TOKEN }, fetch: answer(status), onEvent: (name, data) => events.push([name, data]) });
  const a = await askKesherdBytes("/api/x", "/data", options(200));
  assert.equal(a!.length, 3);
  assert.equal(Buffer.concat(await a!.body.toArray()).toString(), "abc");
  assert.deepEqual(events, [["saved", { id: "א" }]]);
  assert.equal(await askKesherdBytes("/api/x", "/data", options(503)), undefined);
  assert.equal(await askKesherdBytes("/api/x", "/data", { ...options(200), enabled: false }), undefined);
  assert.equal(events.length, 1);
});

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

/** Writes made-up files under a folder. */
async function files(root: string, entries: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(entries)) {
    await mkdir(join(root, name, ".."), { recursive: true });
    await writeFile(join(root, name), text);
  }
}

/** A data folder, a running kesherd and an app without kesherd to compare it with. */
async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-bytes "));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, ["chat folder", "game", "preview folder", "secret", "u", "up"].map((n) => join(dir, n)))) }, stdio: "ignore" });
  const app = Fastify();
  t.after(async () => {
    await stopChild(child);
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  await mkdir(join(dir, "up"));
  for (let i = 0; i < 100 && (await askKesherdRoute("/api/conversations/c/files", dir, options, { "x-kesher-folder": join(dir, "up") })) === undefined; i++) await new Promise((r) => setTimeout(r, 50));
  /** kesherd's answers are the app's: the text, or the bytes and their headers. */
  const same = async (url: string, headers: Record<string, string> = {}) => {
    const here = await app.inject({ url });
    assert.equal(here.statusCode, 200, `${url}: ${here.body}`);
    assert.equal(await askKesherdRoute(url, dir, options, headers), here.body, url);
  };
  const sameBytes = async (url: string, headers: Record<string, string> = {}) => {
    const here = await app.inject({ url });
    assert.equal(here.statusCode, 200, `${url}: ${here.body}`);
    const there = await askKesherdBytes(url, dir, options, headers);
    assert.ok(there, url);
    assert.deepEqual(Buffer.concat(await there.body.toArray()), here.rawPayload, url);
    assert.equal(there.type, here.headers["content-type"], url);
    assert.equal(there.disposition, here.headers["content-disposition"], url);
  };
  /** Left to the app. */
  const left = async (url: string, headers: Record<string, string> = {}) => assert.equal(await askKesherdRoute(url, dir, options, headers), undefined, url);
  return { dir, app, same, sameBytes, left, target: options.target };
}

test("a chat's files: the list and a download equal the app's", { skip }, async (t) => {
  const { dir, app, same, sameBytes, left, target } = await setup(t);
  const root = join(dir, "chat folder");
  // Quotes, where a file name may hold them: not on Windows.
  const quoted = process.platform === "win32" ? "sub/b 'q' (1).md" : 'sub/b "q" (1).md';
  await files(root, { "a.txt": "one", [quoted]: "two", "sub/שלום.txt": "שלום", "node_modules/x.js": "x", "build/y": "y" });
  await utimes(join(root, "a.txt"), 1_700_000_000.0009, 1_700_000_000.9996);
  if (process.platform !== "win32") await symlink(join(dir, "up"), join(root, "link"));
  await fileRoutes(app, { config: { kesherd: {} }, library: { summary: () => ({}) }, conversations: { workspaceOf: async () => root } } as never);
  const folder = { "x-kesher-folder": root };
  await same("/api/conversations/c/files", folder);
  for (const path of ["a.txt", quoted, "sub/שלום.txt"]) await sameBytes(`/api/conversations/c/files/download?path=${encodeURIComponent(path)}`, folder);
  for (const path of ["", "sub", "../up", "/etc/hosts", "none"]) await left(`/api/conversations/c/files/download?path=${encodeURIComponent(path)}`, folder);
  if (process.platform !== "win32") {
    await writeFile(join(dir, "secret"), "s");
    await symlink(join(dir, "secret"), join(root, "out.txt"));
    await left("/api/conversations/c/files/download?path=out.txt", folder);
  }
  await left("/api/conversations/c/files");
  await left("/api/conversations/c/files", { "x-kesher-folder": "relative" });
  // The route with kesherd on answers as the route alone, through kesherd.
  const on = Fastify();
  t.after(() => on.close());
  await fileRoutes(on, { config: { kesherd: { enabled: true } }, paths: { root: dir }, kesherd: { target: () => target }, library: { summary: () => ({}) }, conversations: { workspaceOf: async () => root } } as never);
  const asked = t.mock.method(globalThis, "fetch");
  for (const url of ["/api/conversations/c/files", "/api/conversations/c/files/download?path=a.txt"]) {
    const [here, there] = [await app.inject({ url }), await on.inject({ url })];
    assert.deepEqual([there.statusCode, there.body, there.headers["content-disposition"]], [200, here.body, here.headers["content-disposition"]], url);
  }
  assert.equal(asked.mock.callCount(), 2);
});

/** A small zip (deflated entries), the way Office writes one. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, "utf8");
    const packed = deflateRawSync(raw);
    const n = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(raw), 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, packed);
    centrals.push(central, n);
    offset += 30 + n.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

const XLSX = zip({
  "xl/workbook.xml": '<workbook><sheets><sheet name="Budget &amp; plan" sheetId="1" r:id="rId1"/><sheet name="Empty" sheetId="2" r:id="rId2"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="x" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
  "xl/sharedStrings.xml": "<sst><si><t>Item</t></si><si><t>Cost</t></si><si><r><t>Rent </t></r><r><t>(monthly)</t></r></si><si><t>שכירות</t></si></sst>",
  "xl/worksheets/sheet1.xml":
    '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>4500.5</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Paid?</t></is></c><c r="B3" t="b"><v>1</v></c><c r="D3" t="s"><v>3</v></c></row></sheetData></worksheet>',
  "xl/worksheets/sheet2.xml": "<worksheet><sheetData/></worksheet>",
});

test("a chat's files: a preview equals the app's", { skip }, async (t) => {
  const { dir, app, same, left } = await setup(t);
  const root = join(await realpath(dir), "preview folder");
  const slide = (text: string) => `<p:sld><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sld>`;
  await files(root, { "a.txt": `\ufeffשלום\r\n"q" 😀\u2028\t`, "t.csv": '\ufeffa;b;"c;\nd"\r\n1;2;3\n', "t.tsv": "a\tb\n1\t2\n", "p.html": "<p>x</p>", "i.PNG": "png", "m.glb": "glTF", "bin.dat": "a\u0000b", "sub/.hidden": "h", "d.pdf": "%PDF", "[x].txt": "label" });
  await writeFile(join(root, "b.xlsx"), XLSX);
  await writeFile(join(root, "s.pptx"), zip({ "ppt/slides/slide2.xml": slide("two &amp; more"), "ppt/slides/slide1.xml": slide("one") }));
  await writeFile(join(root, "o.odt"), zip({ "content.xml": "<office:document-content><office:body><office:text><text:p>שורה</text:p></office:text></office:body></office:document-content>" }));
  await writeFile(join(root, "bad.xlsx"), "not a zip");
  await writeFile(join(root, "latin.txt"), Buffer.from([0x61, 0xe9, 0x62]));
  await fileRoutes(app, { config: { kesherd: {} }, library: { summary: () => ({}) }, conversations: { workspaceOf: async () => root } } as never);
  const folder = { "x-kesher-folder": root };
  const url = (path: string) => `/api/conversations/c/files/preview?path=${encodeURIComponent(path)}`;
  for (const path of ["a.txt", "t.csv", "t.tsv", "p.html", "i.PNG", "m.glb", "bin.dat", "sub/.hidden", "b.xlsx", "s.pptx", "o.odt"]) await same(url(path), folder);
  for (const path of ["sub", "d.pdf", "[x].txt", "bad.xlsx", "latin.txt", "none", "../up"]) await left(url(path), folder);
});

test("Godot: a scene and its files equal the app's", { skip }, async (t) => {
  const { dir, app, same, sameBytes, left } = await setup(t);
  const main = [
    '[gd_scene load_steps=9 format=3 uid="uid://a"]',
    '[ext_resource type="Script" path="res://door.gd" id="1_s"]',
    '[ext_resource type="Texture2D" path="res://art/p.PNG" id="2_t"]',
    '[ext_resource type="PackedScene" path="res://door.tscn" id="3_d"]',
    '[ext_resource type="PackedScene" path="res://m/chair.glb" id="4_m"]',
    '[ext_resource type="PackedScene" path="res://missing.tscn" id="5_x"]',
    '[sub_resource type="BoxMesh" id="Box"]',
    "size = Vector3(2, 0.5, 1e-3)",
    '[sub_resource type="CylinderMesh" id="Cyl"]',
    "top_radius = 0.25",
    '[sub_resource type="CircleShape2D" id="Circle"]',
    '[node name="Main" type="Node3D" unique_id=123]',
    'script = ExtResource("1_s")',
    '[node name="חדר" type="MeshInstance3D" parent="."]',
    "transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, -2.5, 0, 3)",
    'mesh = SubResource("Box")',
    '[node name="Pipe" type="MeshInstance3D" parent="."]',
    'mesh = SubResource("Cyl")',
    '[node name="Door" parent="." instance=ExtResource("3_d")]',
    "position = Vector2(4, -0.0)",
    "rotation = -1.5707963",
    "scale = Vector2(2)",
    '[node name="Chair" parent="." instance=ExtResource("4_m")]',
    '[node name="Gone" parent="." instance=ExtResource("5_x")]',
    '[node name="Sprite" type="Sprite2D" parent="Door"]',
    'texture = ExtResource("2_t")',
    'shape = SubResource("Circle")',
  ].join("\r\n");
  const door = ['[gd_scene format=3]', '[sub_resource type="SphereMesh" id="S"]', '[node name="Root" type="MeshInstance3D"]', 'mesh = SubResource("S")', '[node name="Knob" parent="."]', '[node name="Again" parent="Knob" instance=ExtResource("self")]', ""].join("\n");
  await files(dir, { "game/project.godot": "", "game/main.tscn": main, "game/door.tscn": door, "game/old.tscn": "[gd_scene format=2]\n", "game/m/chair.glb": "glTF\u0000\u0001", "game/m/a.gltf": "{}", "game/art/p.svg": "<svg/>" });
  await godotSceneRoutes(app, {} as never);
  const game = `project=${encodeURIComponent(join(dir, "game"))}`;
  await same(`/api/godot/scene?${game}&scene=${encodeURIComponent("res://main.tscn")}`);
  await same(`/api/godot/scene?${game}&scene=door.tscn`);
  for (const path of ["res://m/chair.glb", "m/a.gltf", "res://art/p.svg"]) await sameBytes(`/api/godot/asset?${game}&path=${encodeURIComponent(path)}`);
  await left(`/api/godot/scene?${game}&scene=old.tscn`);
  await left(`/api/godot/scene?${game}&scene=none.tscn`);
  await left(`/api/godot/asset?${game}&path=main.tscn`);
  await left(`/api/godot/asset?${game}&path=${encodeURIComponent("../secret.png")}`);
});

test("Unity: an asset equals the app's", { skip }, async (t) => {
  const { dir, app, sameBytes, left } = await setup(t);
  await files(dir, { "u/Assets/m/a.fbx": "FBX\u0000", "u/Assets/p.JPG": "jpg", "u/Assets/s.cs": "x", "u/ProjectSettings/x": "" });
  await unitySceneRoutes(app);
  const project = `project=${encodeURIComponent(join(dir, "u"))}`;
  for (const path of ["Assets/m/a.fbx", "Assets/p.JPG"]) await sameBytes(`/api/unity/asset?${project}&path=${encodeURIComponent(path)}`);
  for (const path of ["Assets/s.cs", "Assets/../x.png", "assets/p.JPG", "Assets/none.png"]) await left(`/api/unity/asset?${project}&path=${encodeURIComponent(path)}`);
});
