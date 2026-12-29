/** The identity check of reading a Unity scene moved to kesherd (K69). The golden answer is also checked by cargo test. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { unitySceneOf, unitySceneRoutes } from "./routes/unity-scene.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
const golden = fileURLToPath(new URL("../../../apps/kesherd/crates/kesher-core/src/unity/golden", import.meta.url));
/** The answer without the file's time, which a checkout sets. */
const still = (answer: object): unknown => JSON.parse(JSON.stringify({ ...answer, mtime: 0 }));

test("Unity: the golden scene reads as written down", async () => {
  const here = still(await unitySceneOf(golden, "Assets/Scenes/main.unity"));
  if (process.env.UPDATE_GOLDEN) await writeFile(join(golden, "expected.json"), `${JSON.stringify(here)}\n`);
  assert.deepEqual(here, JSON.parse(await readFile(join(golden, "expected.json"), "utf8")));
});

/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
test("Unity: kesherd's scene is the app's", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-unity "));
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, ["p", "linked"].map((n) => join(dir, n)))) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });
  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN }, timeoutMs: 30_000 };
  const project = join(dir, "p");
  await cp(golden, project, { recursive: true });
  const url = (scene: string, root = project) => `/api/unity/scene?project=${encodeURIComponent(root)}&scene=${encodeURIComponent(scene)}`;
  let first: string | undefined;
  for (let i = 0; i < 100 && first === undefined; i++) {
    first = await askKesherdRoute(url("Assets/Scenes/main.unity"), dir, options);
    if (first === undefined) await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(first, JSON.stringify(await unitySceneOf(project, "Assets/Scenes/main.unity")));
  // The route answers kesherd's text when it gives one, and reads itself otherwise.
  const on = Fastify();
  t.after(() => on.close());
  await unitySceneRoutes(on, undefined, undefined, undefined, (asked) => askKesherdRoute(asked, dir, options));
  const asked = t.mock.method(globalThis, "fetch");
  assert.equal((await on.inject({ url: url("Assets/Scenes/main.unity") })).body, first);
  assert.equal((await on.inject({ url: url("Assets/none.unity") })).statusCode, 404);
  assert.equal(asked.mock.callCount(), 2);
  asked.mock.restore();
  /** Left to the app. */
  const left = async (scene: string) => assert.equal(await askKesherdRoute(url(scene), dir, options), undefined, scene);
  await writeFile(join(project, "Assets", "binary.unity"), "\u0000\u0001");
  for (const scene of ["Assets/binary.unity", "Assets/none.unity", "Assets/Door.cs", "Assets/../x.unity", "Other/a.unity", "/etc/hosts"]) await left(scene);
  if (process.platform !== "win32") {
    await writeFile(join(dir, "out.unity"), "%YAML 1.1\n--- !u!1 &1\nGameObject:\n  m_Name: out\n");
    await symlink(join(dir, "out.unity"), join(project, "Assets", "out.unity"));
    await left("Assets/out.unity");
    // A .meta that is a link: the app follows it, kesherd does not.
    const linked = join(dir, "linked");
    await cp(golden, linked, { recursive: true });
    await symlink(join(dir, "out.unity"), join(linked, "Assets", "x.png.meta"));
    assert.equal(await askKesherdRoute(url("Assets/Scenes/main.unity", linked), dir, options), undefined);
  }
});
