import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RUST_GROUPS, rustGroupStates, setRustOwner, type RustGroupSlot } from "./rust-groups/index.js";
import { createKesherServer } from "./server.js";
import { rmRetry } from "./test-util.js";

const settings = (enabled: boolean, sessions = false) => ({ enabled, sessions, owners: {} as Record<string, string> });

test("groups: each once, with both names; only the helpers are ready; dependencies exist", () => {
  const ids = RUST_GROUPS.map((g) => g.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const g of RUST_GROUPS) assert.ok(g.he && g.en && g.dependsOn.every((d) => ids.includes(d)), g.id);
  assert.deepEqual(RUST_GROUPS.filter((g) => g.ready).map((g) => g.id), ["helpers"]);
});

test("groups: on only with the main toggle; chat storage follows kesherd.sessions", () => {
  const on = (enabled: boolean, sessions: boolean) => rustGroupStates(settings(enabled, sessions)).filter((g) => g.on).map((g) => g.id);
  assert.deepEqual(on(false, false), []);
  assert.deepEqual(on(false, true), []);
  assert.deepEqual(on(true, false), ["helpers"]);
  assert.deepEqual(on(true, true), ["helpers", "chats"]);
});

test("owners: an unready group is refused; a ready one waits for what it depends on", () => {
  const k = settings(true);
  for (const g of RUST_GROUPS.filter((x) => !x.ready)) assert.equal(setRustOwner(k, g.id, "kesherd")?.status, 409, g.id);
  assert.deepEqual(k.owners, {});
  assert.equal(setRustOwner(k, "nothing", "app")?.status, 404);
  assert.equal(setRustOwner(k, "tasks", "other")?.status, 400);
  assert.equal(setRustOwner(k, "helpers", "app")?.status, 400);
  const slot = (id: string, dependsOn: string[] = []): RustGroupSlot => ({ id, he: id, en: id, ready: true, dependsOn, on: (s) => s.owners?.[id] === "kesherd" });
  const slots = [slot("a"), slot("b", ["a"])];
  assert.equal(setRustOwner(k, "b", "kesherd", slots)?.status, 409);
  assert.equal(setRustOwner(k, "a", "kesherd", slots), undefined);
  assert.equal(setRustOwner(k, "b", "kesherd", slots), undefined);
  assert.deepEqual(k.owners, { a: "kesherd", b: "kesherd" });
});

test("route: an old config.json loads unchanged; the phone reads and cannot change an owner", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-groups-"));
  await writeFile(join(dataDir, "config.json"), JSON.stringify({ kesherd: { enabled: false } }));
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  t.after(async () => {
    await server.close();
    await rmRetry(dataDir);
  });
  const read = await server.app.inject({ method: "GET", url: "/api/rust-groups" });
  assert.equal((read.json() as { groups: unknown[] }).groups.length, RUST_GROUPS.length);
  const put = (url: string, remoteAddress: string) => server.app.inject({ method: "PUT", url, remoteAddress, payload: { owner: "kesherd" } });
  assert.equal((await put("/api/rust-groups/tasks", "127.0.0.1")).statusCode, 409);
  assert.ok([401, 403].includes((await put("/api/rust-groups/tasks", "192.168.1.20")).statusCode));
  const saved = (JSON.parse(await readFile(join(dataDir, "config.json"), "utf8")) as { kesherd: { enabled: boolean; owners?: object } }).kesherd;
  assert.deepEqual([saved.enabled, saved.owners ?? {}], [false, {}]);
});
