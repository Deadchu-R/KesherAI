/**
 * The computer control group's switch (rust-groups/machine.ts), and off, on and off again against a built kesherd
 * (KESHERD_BIN=<path to the program>; that part is skipped without it).
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { rustGroupStates, setRustOwner, type SlotSettings } from "./rust-groups/index.js";
import { createKesherServer } from "./server.js";
import { rmRetry } from "./test-util.js";
import { kesherdChild, kesherdData } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

test("owners: computer control is shown on as config.json has it, can be turned off, and cannot be turned on", () => {
  const k: { enabled: boolean; sessions: boolean; owners: Record<string, string> } = { enabled: true, sessions: false, owners: {} };
  const cfg: SlotSettings = { taskInbox: {} };
  const state = () => rustGroupStates(k, cfg).find((g) => g.id === "machine")!;
  assert.deepEqual([state().ready, state().on, state().switchable], [false, false, false]);
  assert.equal(setRustOwner(k, "machine", "kesherd")?.status, 409);
  assert.deepEqual(k.owners, {});
  k.owners["machine"] = "kesherd";
  assert.deepEqual([state().on, state().switchable], [true, true]);
  k.enabled = false;
  assert.equal(state().on, false, "with the main toggle only");
  k.enabled = true;
  assert.equal(setRustOwner(k, "machine", "app"), undefined);
  assert.deepEqual([state().on, state().switchable, k.owners], [false, false, { machine: "app" }]);
});

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

// The switch is not offered yet, so "on" is written into config.json by hand, as the card cannot.
test("computer control off, on and off again: kesherd answers only while on, and no setting is lost", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-machine-"));
  const computer = { enabled: false, visionModel: "ui-tars-1.5-7b", visionGpu: 1 };
  await writeFile(join(dataDir, "config.json"), JSON.stringify({ kesherd: { enabled: true }, computer }));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const child = kesherdChild(spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dataDir)) }, stdio: "ignore" }));
  const gone = new Promise((done) => child.once("exit", done));
  // The app's polls of the computer's host channel, as they leave it.
  let polls = 0;
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (String(input) === `${url}/v1/computer`) polls += 1;
    return real(input, init);
  };
  const start = () => createKesherServer({ dataDir, autodetect: false, pluginRoots: [], kesherd: { target: async () => ({ url, token: TOKEN }), stop: () => undefined } });
  let server: Awaited<ReturnType<typeof start>> | undefined;
  t.after(async () => {
    globalThis.fetch = real;
    await server?.close();
    child.kill("SIGKILL");
    await gone;
    await rmRetry(dataDir);
  });
  const until = async (check: () => Promise<boolean> | boolean, what: string) => {
    const end = Date.now() + 30_000;
    while (!(await check())) {
      assert.ok(Date.now() < end, `timed out: ${what}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  await until(() => real(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false), "kesherd to start");
  server = await start();

  const ask = async (path: string, local = true) =>
    (await real(`${url}${path}`, { headers: { authorization: `Bearer ${TOKEN}`, "x-kesher-data": encodeURIComponent(dataDir), ...(local ? { "x-kesher-local": "1" } : {}) } })).status;
  const config = async () => JSON.parse(await readFile(join(dataDir, "config.json"), "utf8")) as { computer: unknown; kesherd: { owners?: Record<string, string> } };
  /** What the app itself answers, which the switch must not change. */
  const own = async () => Promise.all(["/api/computer/status", "/api/ides", "/api/ssh"].map(async (path) => {
    const r = await server!.app.inject({ method: "GET", url: path, remoteAddress: "127.0.0.1" });
    return [path, r.statusCode, r.json()];
  }));
  const card = async () => {
    const r = await server!.app.inject({ method: "GET", url: "/api/rust-groups", remoteAddress: "127.0.0.1" });
    return (r.json() as { groups: Array<{ id: string; on: boolean; switchable: boolean }> }).groups.find((g) => g.id === "machine")!;
  };
  const put = (owner: string) => server!.app.inject({ method: "PUT", url: "/api/rust-groups/machine", remoteAddress: "127.0.0.1", payload: { owner } });

  const saved = await server.app.inject({ method: "PUT", url: "/api/control/settings", remoteAddress: "127.0.0.1", payload: { stepBudget: 17, blocked: ["blocked.example"] } });
  assert.equal(saved.statusCode, 200, saved.body);
  const control = async () => (await server!.app.inject({ method: "GET", url: "/api/control/settings", remoteAddress: "127.0.0.1" })).json() as unknown;
  const chosen = await control();
  const before = await own();
  assert.equal((await put("kesherd")).statusCode, 409);
  assert.equal(await ask("/api/ides"), 501);
  assert.equal(polls, 0, "the app asks for no computer calls while off");

  await server.close();
  const on = await config();
  await writeFile(join(dataDir, "config.json"), JSON.stringify({ ...on, kesherd: { ...on.kesherd, owners: { ...on.kesherd.owners, machine: "kesherd" } } }));
  server = await start();
  await until(() => polls > 0, "the app to open the computer's channel");
  assert.deepEqual([(await card()).on, (await card()).switchable], [true, true]);
  assert.equal(await ask("/api/ides"), 200);
  assert.equal(await ask("/api/ssh"), 200);
  assert.equal(await ask("/api/ssh", false), 403, "SSH only for a request of this computer");
  assert.deepEqual(await own(), before);

  // Off by the card's own switch: kesherd stops answering at once, and a restart opens no channel.
  assert.equal((await put("app")).statusCode, 200);
  assert.equal(await ask("/api/ides"), 501);
  await server.close();
  polls = 0;
  server = await start();
  assert.equal(await ask("/api/ssh"), 501);
  assert.deepEqual([(await card()).on, (await card()).switchable], [false, false]);
  assert.deepEqual(await own(), before);
  assert.deepEqual(await control(), chosen);
  const after = await config();
  assert.deepEqual(after.computer, computer);
  assert.equal(after.kesherd.owners?.["machine"], "app");
  assert.equal(polls, 0);
});
