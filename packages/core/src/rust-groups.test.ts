import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RUST_GROUPS, rustGroupStates, setRustOwner, type RustGroupSlot } from "./rust-groups/index.js";
import { chatStorage } from "./rust-groups/chats.js";
import { helpers } from "./rust-groups/helpers.js";
import { createKesherServer } from "./server.js";
import { rmRetry } from "./test-util.js";

const settings = (enabled: boolean, sessions = false) => ({ enabled, sessions, owners: {} as Record<string, string> });

/** Chat storage is not offered on Windows. */
const noChats = process.platform === "win32" && "chat storage is not offered on Windows";

test("groups: each once, with both names; the helpers and chat storage are ready; dependencies exist", () => {
  const ids = RUST_GROUPS.map((g) => g.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const g of RUST_GROUPS) assert.ok(g.he && g.en && g.dependsOn.every((d) => ids.includes(d)), g.id);
  assert.deepEqual(RUST_GROUPS.filter((g) => g.ready).map((g) => g.id), noChats ? ["helpers"] : ["helpers", "chats"]);
  assert.deepEqual(rustGroupStates(settings(true)).filter((g) => g.switchable).map((g) => g.id), noChats ? [] : ["chats"]);
  // On by config.json: there is a switch on every platform, to turn it off.
  assert.deepEqual(rustGroupStates(settings(true, true)).filter((g) => g.switchable).map((g) => g.id), ["chats"]);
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

test("owners: chat storage is refused on Windows and can still be turned off there", () => {
  const slots = [helpers, chatStorage("win32")];
  const k = settings(true);
  assert.equal(setRustOwner(k, "chats", "kesherd", slots)?.status, 409);
  assert.equal(k.sessions, false);
  k.sessions = true;
  assert.equal(setRustOwner(k, "chats", "app", slots), undefined);
  assert.equal(k.sessions, false);
});

test("owners: chat storage writes kesherd.sessions, and only with the main toggle", { skip: noChats }, () => {
  const off = settings(false);
  assert.equal(setRustOwner(off, "chats", "kesherd")?.status, 409);
  assert.equal(off.sessions, false);
  const k = settings(true);
  assert.equal(setRustOwner(k, "chats", "kesherd"), undefined);
  assert.equal(k.sessions, true);
  assert.equal(setRustOwner(k, "chats", "app"), undefined);
  assert.equal(k.sessions, false);
  assert.deepEqual(k.owners, {});
  // Giving it back is allowed with the main toggle off too.
  const stored = settings(false, true);
  assert.equal(setRustOwner(stored, "chats", "app"), undefined);
  assert.equal(stored.sessions, false);
});

test("route: the computer turns chat storage on and off; the phone and a tunnel cannot", { skip: noChats }, async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-groups-"));
  await writeFile(join(dataDir, "config.json"), JSON.stringify({ kesherd: { enabled: true } }));
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  t.after(async () => {
    await server.close();
    await rmRetry(dataDir);
  });
  const put = (owner: string, remoteAddress = "127.0.0.1", headers: Record<string, string> = {}) => server.app.inject({ method: "PUT", url: "/api/rust-groups/chats", remoteAddress, headers, payload: { owner } });
  const sessions = async () => (JSON.parse(await readFile(join(dataDir, "config.json"), "utf8")) as { kesherd: { sessions?: boolean } }).kesherd.sessions === true;
  const on = await put("kesherd");
  assert.equal(on.statusCode, 200);
  assert.equal((on.json() as { local: boolean }).local, true);
  assert.equal(await sessions(), true);
  for (const phone of [put("app", "192.168.1.20"), put("app", "127.0.0.1", { "x-forwarded-for": "203.0.113.5" })]) assert.ok([401, 403].includes((await phone).statusCode));
  assert.equal(await sessions(), true);
  assert.equal((await put("app")).statusCode, 200);
  assert.equal(await sessions(), false);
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
