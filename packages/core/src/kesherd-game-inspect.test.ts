/** The identity check of one inspector file's read moved to kesherd (K67). The golden answers are checked by cargo test. */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { readInspectorFile } from "./kesherd-game-inspect.js";
import { askKesherdRoute, type KesherdPortOptions, type KesherdServices } from "./kesherd-port.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
const root = fileURLToPath(new URL("../../../", import.meta.url));
const SERVICES = { config: {}, paths: { root: "" } } as unknown as KesherdServices;
const UNITY = "%YAML 1.1\n--- !u!1 &1\nGameObject:\n  m_Component:\n  - component: {fileID: 2}\n  m_Name: כדור \"a\"\n--- !u!54 &2\nRigidbody:\n  m_GameObject: {fileID: 1}\n  m_Mass: 1\n";

test("the game-inspector golden fixture is what the TypeScript answers today", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "inspect-golden-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "game-inspector.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out } });
  const committed = await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures/game-inspector.jsonl"), "utf8");
  assert.equal(await readFile(join(out, "game-inspector.jsonl"), "utf8"), committed.replaceAll("\r\n", "\n"), "run tools/identity/fixtures/game-inspector.ts, then cargo test");
});

test("a file kesherd does not answer is read here; an answer is passed on", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "inspect-read-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const abs = join(dir, "many.tscn");
  await writeFile(abs, `[gd_scene]\n${'[node name="n" parent="."]\n'.repeat(3001)}`);
  const file = { abs, rel: "a b&c.tscn" };
  const here = await readInspectorFile(SERVICES, dir, "godot", file, async () => undefined);
  assert.equal(here.objects.length, 3000);
  assert.equal(here.truncated, true);
  let asked = "";
  const there = await readInspectorFile(SERVICES, dir, "godot", file, async (url) => ((asked = url), '{"objects":[]}'));
  assert.deepEqual(there, { objects: [], truncated: false });
  assert.equal(asked, "/api/games/inspect?engine=godot&path=a%20b%26c.tscn");
  await assert.rejects(readInspectorFile(SERVICES, dir, "unity", file, async () => undefined), /not a Unity file/);
});

/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
test("kesherd's inspector read is the app's", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-inspect "));
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const project = join(dir, "משחק 1");
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, [project])) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });
  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN }, timeoutMs: 30_000 };
  await mkdir(join(project, "Assets"), { recursive: true });
  const files = [
    ["unity", "Assets/כדור & +.prefab", UNITY],
    ["godot", "main.tscn", '[gd_scene format=3]\r\n[ext_resource type="Script" path="res://a.gd" id="1"]\r\n[node name="R" type="Node3D"]\r\nscript = ExtResource("1")\r\np = Vector3(1, 2, 3)\r\n'],
  ] as const;
  for (let i = 0; i < 100 && !(await fetch(`${options.target!.url}/`).catch(() => undefined)); i++) await new Promise((r) => setTimeout(r, 50));
  for (const [engine, rel, text] of files) {
    const file = { abs: join(project, rel), rel };
    await writeFile(file.abs, text);
    let answered = false;
    const there = await readInspectorFile(SERVICES, project, engine, file, async (url, _s, headers) => {
      const answer = await askKesherdRoute(url, dir, options, headers);
      answered = answer !== undefined;
      return answer;
    });
    assert.ok(answered, rel);
    assert.equal(JSON.stringify(there), JSON.stringify(await readInspectorFile(SERVICES, project, engine, file, async () => undefined)), rel);
  }
});
