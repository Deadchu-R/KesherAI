/** The identity check of the game project reads moved to kesherd: a Unity project's C# scripts. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { listUnityScripts } from "./game-projects.js";
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";

const TOKEN = "test-token-0123456789";

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

// Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("Unity scripts: kesherd's answer equals the app's", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-projects "));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN }, stdio: "ignore" });
  t.after(async () => {
    child.kill();
    await rm(dir, { recursive: true, force: true });
  });
  const project = join(dir, "My Game פרויקט");
  for (const file of ["Assets/Scripts/Player.cs", "Assets/_Project/b.cs", "Assets/_code/c.cs", "Assets/Art/Deep/d.cs", "Assets/.hidden/no.cs", "Assets/StreamingAssets/no.cs", "Assets/notes.txt", "Assets/שלום.cs"]) {
    await mkdir(dirname(join(project, file)), { recursive: true });
    await writeFile(join(project, file), "class A {}");
  }

  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  const ask = (folder: string) => askKesherdRoute("/api/unity/scripts", dir, options, { "x-kesher-folder": folder });
  for (let i = 0; i < 100 && (await ask(project)) === undefined; i++) await new Promise((r) => setTimeout(r, 50));
  for (const folder of [project, dir]) assert.equal(await ask(folder), JSON.stringify(await listUnityScripts(folder)), folder);
  // Left to the app: no such folder, and a folder that is not a full path.
  for (const folder of [join(dir, "none"), "relative"]) assert.equal(await ask(folder), undefined, folder);
});
