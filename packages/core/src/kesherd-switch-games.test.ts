/**
 * The `games` switch against a built kesherd (KESHERD_BIN=<path to the program>; skipped without it): the group is not
 * ready, so the card refuses to turn it on; a `config.json` that names kesherd for it (off, on, off) loses nothing.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { gamesOwner } from "./kesherd-games-owner.js";
import { createKesherServer } from "./server.js";
import { rmRetry } from "./test-util.js";
import { kesherdChild, kesherdData } from "./test-utils.js";

process.env.KESHER_CHECKPOINTS_MIN_FREE_GB = "0";

const TOKEN = "test-token-0123456789";
const skip = !process.env.KESHERD_BIN;

async function until(check: () => Promise<boolean> | boolean, what: string): Promise<void> {
  const end = Date.now() + 30_000;
  while (!(await check())) {
    assert.ok(Date.now() < end, `timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

/** The app beside a running kesherd. */
async function app(t: TestContext) {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-games-machine-"));
  await writeFile(join(dataDir, "config.json"), JSON.stringify({ kesherd: { enabled: false } }));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dataDir)) };
  const child = kesherdChild(spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env, stdio: "ignore" }));
  const link = { target: async () => ({ url, token: TOKEN }), stop: () => undefined };
  const start = () => createKesherServer({ dataDir, autodetect: false, pluginRoots: [], kesherd: link });
  let server: Awaited<ReturnType<typeof start>> | undefined;
  t.after(async () => {
    await server?.close();
    const gone = child.exitCode === null ? new Promise((done) => child.once("exit", done)) : undefined;
    child.kill("SIGKILL");
    await gone;
    await rmRetry(dataDir);
  });
  const ask = (path: string) => fetch(`${url}${path}`, { headers: { authorization: `Bearer ${TOKEN}`, "x-kesher-data": encodeURIComponent(dataDir) } });
  await until(() => ask("/v1/health").then((r) => r.ok, () => false), "kesherd to start");
  server = await start();
  const inject = (method: "GET" | "POST" | "PUT", path: string, payload?: Record<string, unknown>) => server!.app.inject({ method, url: path, ...(payload ? { payload } : {}) });
  const call = async (method: "GET" | "POST" | "PUT", path: string, payload?: Record<string, unknown>) => {
    const r = await inject(method, path, payload);
    assert.ok(r.statusCode < 300, `${method} ${path}: ${r.statusCode} ${r.body}`);
    return r.json() as Record<string, unknown>;
  };
  const saved = async () => JSON.parse(await readFile(join(dataDir, "config.json"), "utf8")) as { kesherd: { enabled: boolean; owners?: Record<string, string> } } & Record<string, unknown>;
  /** As someone editing `config.json` by hand: the card refuses a group that is not ready. */
  const handOver = async (id: string) => {
    await server!.close();
    const config = await saved();
    config.kesherd.owners = { ...config.kesherd.owners, [id]: "kesherd" };
    await writeFile(join(dataDir, "config.json"), JSON.stringify(config));
    server = await start();
  };
  const restart = async () => {
    await server!.close();
    server = await start();
  };
  const group = async (id: string) => ((await call("GET", "/api/rust-groups")).groups as Array<{ id: string; on: boolean; ready: boolean; switchable: boolean }>).find((g) => g.id === id)!;
  await call("PUT", "/api/kesherd", { enabled: true });
  return { dataDir, url, inject, call, saved, handOver, restart, group, server: () => server! };
}

test("the games group: kesherd's closed paths leave it with the app, and off, on and off again keeps the checkpoints", { skip, timeout: 120_000 }, async (t) => {
  const a = await app(t);
  const project = join(a.dataDir, "made-up-game");
  await mkdir(project);
  const file = join(project, "level.tscn");
  await writeFile(file, "first שלום");
  const capture = (label: string) => a.server().services.gameCheckpoints.beforeSave("godot", project, "editor", label, [file]);
  await capture("before the switch");
  const labels = async () => ((await a.call("GET", "/api/games/checkpoints")).checkpoints as Array<{ label: string }>).map((c) => c.label);

  assert.equal((await a.inject("PUT", "/api/rust-groups/games", { owner: "kesherd" })).statusCode, 409);
  await a.handOver("games");
  assert.equal((await a.group("games")).on, true);
  // The app's side asks the real kesherd: it still names paths of the group as closed, so nothing is taken.
  const owner = gamesOwner({ config: { kesherd: { enabled: true, owners: { games: "kesherd" }, url: a.url } }, dataDir: a.dataDir, link: () => ({ target: async () => ({ url: a.url, token: TOKEN }), stop: () => undefined }) });
  const answer = await owner.ask();
  assert.equal(answer?.owner, "app");
  assert.ok(answer.closed.includes("/api/unreal") && answer.closed.includes("/api/godot/connect"));
  assert.equal(await owner.take(), false);
  assert.equal((await owner.ask())?.owner, "app");
  assert.deepEqual(await labels(), ["before the switch"]);
  await writeFile(file, "second");
  await capture("while it was named");

  await a.call("PUT", "/api/rust-groups/games", { owner: "app" });
  await a.restart();
  assert.equal((await a.group("games")).on, false);
  assert.deepEqual(await labels(), ["while it was named", "before the switch"]);
  assert.equal(await readFile(file, "utf8"), "second");
});
