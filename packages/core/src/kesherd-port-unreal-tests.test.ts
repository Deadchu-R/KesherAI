/** The identity check of the kept Unreal play tests kesherd reads: the list (K64) and the Functional Test stub (K65). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { functionalTestStub, listPlans, loadPlan } from "./play-test.js";
import { kesherdData, stopChild } from "./test-utils.js";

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
test("kept play tests: kesherd's list and stubs equal the app's", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-plays "));
  const project = join(dir, "Game");
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, [project])) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });

  const plans = join(project, "Content", "KesherTests");
  await mkdir(plans, { recursive: true });
  await writeFile(join(project, "Game.uproject"), "{}");
  const all = {
    name: "Jump over the wall",
    description: " up and over ",
    map: "/Game/Tests/TestMap",
    timeout: 30,
    steps: [
      { do: "spawn", class: "/Game/BP_Enemy.BP_Enemy_C", offset: [1, 2], possess: true },
      { do: "possess", actor: "player" },
      { do: "input", action: "/Game/Input/IA_Jump", value: [1, 0], frames: 900 },
      { do: "key", key: "SpaceBar" },
      { do: "axis", key: "Gamepad_LeftY", value: -1 },
      { do: "wait", seconds: 2 },
      { do: "wait", until: { actor: "player", property: "location.z", op: ">", value: 100 } },
      { do: "assert", actor: "player", property: "speed", op: 5, value: "x" },
      { do: "screenshot" },
      { do: "screenshot", name: "the end" },
    ],
  };
  await writeFile(join(plans, "Jump_over_the_wall.json"), JSON.stringify(all));
  await writeFile(join(plans, "Short.json"), JSON.stringify({ steps: [{ do: "screenshot" }] }));
  await writeFile(join(plans, "Bad.json"), JSON.stringify({ steps: [{ do: "fly" }] }));
  await writeFile(join(plans, "Broken.json"), "{");

  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  const ask = (path: string) => askKesherdRoute(path, dir, options);
  const from = `project=${encodeURIComponent(project)}`;
  for (let i = 0; i < 100 && (await ask(`/api/unreal/play-tests?${from}`)) === undefined; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await ask(`/api/unreal/play-tests?${from}`), JSON.stringify({ tests: await listPlans(project) }));
  for (const name of ["Jump over the wall", "Short"]) {
    for (const kind of ["cpp", "blueprint"] as const) {
      const text = functionalTestStub(await loadPlan(project, name), kind);
      assert.equal(await ask(`/api/unreal/play-tests/stub?${from}&name=${encodeURIComponent(name)}&kind=${kind}`), JSON.stringify({ text }), `${name} ${kind}`);
    }
  }
  // Left to the app, which says what is wrong: no such test, and files that are not plans.
  for (const name of ["Missing", "Bad", "Broken"]) assert.equal(await ask(`/api/unreal/play-tests/stub?${from}&name=${name}&kind=cpp`), undefined, name);
  // Non-ASCII written as a JSON escape in an ASCII file: JavaScript trims and cuts it its own way, so the app lists.
  await writeFile(join(plans, "Escaped.json"), String.raw`{"name":"Escaped","description":"\u00a0padded\u00a0","steps":[{"do":"screenshot"}]}`);
  assert.equal(await ask(`/api/unreal/play-tests?${from}`), undefined, "escaped non-ASCII");
  // Plain ASCII on disk can still spell other text (\u00a0, which only JavaScript trims; a pair, counted as two): left to the app.
  for (const description of ["\\u00a0spaced\\u00a0", "\\ud83d\\ude00".repeat(400)]) {
    await writeFile(join(plans, "Escaped.json"), `{"description":"${description}","steps":[{"do":"screenshot"}]}`);
    assert.equal(await ask(`/api/unreal/play-tests?${from}`), undefined);
  }
});
