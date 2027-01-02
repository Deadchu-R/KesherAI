import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RUST_GROUPS, rustGroupStates, setRustOwner, type RustGroupSlot, type SlotSettings } from "./rust-groups/index.js";
import { createKesherServer } from "./server.js";
import { rmRetry } from "./test-util.js";

const settings = (enabled: boolean, sessions = false) => ({ enabled, sessions, owners: {} as Record<string, string> });

test("groups: each once, with both names; the helpers, chat storage, settings and the data stores are ready; dependencies exist", () => {
  const ids = RUST_GROUPS.map((g) => g.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const g of RUST_GROUPS) assert.ok(g.he && g.en && g.dependsOn.every((d) => ids.includes(d)), g.id);
  assert.deepEqual(RUST_GROUPS.filter((g) => g.ready).map((g) => g.id), ["helpers", "chats", "settings", "data"]);
  assert.deepEqual(rustGroupStates(settings(true)).filter((g) => g.switchable).map((g) => g.id), ["chats", "settings", "data"]);
  // On by config.json: the switch is there to turn it off.
  assert.deepEqual(rustGroupStates(settings(true, true)).filter((g) => g.switchable).map((g) => g.id), ["chats", "settings", "data"]);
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

test("owners: chat storage writes kesherd.sessions, and only with the main toggle", () => {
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

test("owners: the data switch writes every store that can move, and nothing else", () => {
  const stores = ["sd-prompts", "sd-canvases", "sd-design-proposals", "sd-sheets", "sd-decks", "sd-pages", "sd-ideas", "sd-study", "sd-travel"];
  const all = (owner: string) => Object.fromEntries(stores.map((id) => [id, owner]));
  const k = settings(true);
  k.owners["settings"] = "app";
  const state = () => rustGroupStates(k).find((g) => g.id === "data")!;
  assert.equal(setRustOwner(settings(false), "data", "kesherd")?.status, 409, "with the main toggle only");
  assert.equal(setRustOwner(k, "data", "kesherd"), undefined);
  assert.deepEqual(k.owners, { settings: "app", ...all("kesherd") });
  assert.equal(state().on, true);
  assert.equal(setRustOwner(k, "data", "app"), undefined);
  assert.deepEqual(k.owners, { settings: "app", ...all("app") });
  assert.equal(state().on, false);
  // One store set by hand in config.json: shown on, so the card can turn it off.
  k.owners["sd-sheets"] = "kesherd";
  assert.equal(state().on, true);
});

test("owners: the task runner reads and writes taskInbox.engine, and is refused while not ready", () => {
  const k = settings(true);
  const cfg: SlotSettings = { taskInbox: {} };
  const state = () => rustGroupStates(k, cfg).find((g) => g.id === "tasks")!;
  assert.deepEqual([state().on, state().switchable], [false, false]);
  assert.equal(setRustOwner(k, "tasks", "kesherd", RUST_GROUPS, cfg)?.status, 409);
  assert.equal(setRustOwner(k, "tasks", "app", RUST_GROUPS, cfg), undefined);
  assert.deepEqual([cfg.taskInbox, k.owners], [{}, {}], "off writes nothing");
  // Set by config.json: shown on, with the switch there to turn it off, and only with the main toggle.
  cfg.taskInbox.engine = "kesherd";
  assert.deepEqual([state().on, state().switchable], [true, true]);
  assert.equal(rustGroupStates(settings(false), cfg).find((g) => g.id === "tasks")!.on, false);
  assert.equal(setRustOwner(k, "tasks", "app", RUST_GROUPS, cfg), undefined);
  assert.equal(cfg.taskInbox.engine, "app");
  assert.deepEqual([state().on, state().switchable, k.owners], [false, false, {}]);
  // Once ready, the same slot turns it on: with the main toggle only.
  const ready = RUST_GROUPS.map((g) => (g.id === "tasks" ? { ...g, ready: true } : g));
  assert.equal(setRustOwner(settings(false), "tasks", "kesherd", ready, cfg)?.status, 409);
  assert.equal(setRustOwner(k, "tasks", "kesherd", ready, cfg), undefined);
  assert.equal(cfg.taskInbox.engine, "kesherd");
});

test("route: the task runner's switch turns off a kesherd set in config.json, and cannot turn it on", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-groups-"));
  await writeFile(join(dataDir, "config.json"), JSON.stringify({ kesherd: { enabled: false }, taskInbox: { engine: "kesherd" } }));
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  t.after(async () => {
    await server.close();
    await rmRetry(dataDir);
  });
  const put = (owner: string) => server.app.inject({ method: "PUT", url: "/api/rust-groups/tasks", remoteAddress: "127.0.0.1", payload: { owner } });
  const engine = async () => (JSON.parse(await readFile(join(dataDir, "config.json"), "utf8")) as { taskInbox: { engine?: string } }).taskInbox.engine;
  assert.equal((await put("app")).statusCode, 200);
  assert.equal(await engine(), "app");
  assert.equal((await put("kesherd")).statusCode, 409);
  assert.equal(await engine(), "app");
});

test("the settings file's switch is offered: on with the main toggle only, and back", () => {
  const off = settings(false);
  assert.equal(setRustOwner(off, "settings", "kesherd")?.status, 409);
  const k = settings(true);
  assert.equal(setRustOwner(k, "settings", "kesherd"), undefined);
  const state = rustGroupStates(k).find((g) => g.id === "settings")!;
  assert.deepEqual([state.ready, state.switchable, state.on], [true, true, true]);
  assert.equal(setRustOwner(k, "settings", "app"), undefined);
  assert.equal(rustGroupStates(k).find((g) => g.id === "settings")!.on, false);
});

test("route: the computer turns chat storage on and off; the phone and a tunnel cannot", async (t) => {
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

test("owners: unattended agents are not ready, and show on only while the task runner is on the new engine", () => {
  const k = settings(true);
  const cfg: SlotSettings = { taskInbox: {} };
  const state = () => rustGroupStates(k, cfg).find((g) => g.id === "agents")!;
  assert.equal(setRustOwner(k, "agents", "kesherd", RUST_GROUPS, cfg)?.status, 409);
  assert.deepEqual([state().on, state().switchable], [false, false]);
  // Named in config.json by hand: no loop is kesherd's while the task inbox runs in the app, and the card says so.
  k.owners["agents"] = "kesherd";
  assert.equal(state().on, false);
  cfg.taskInbox.engine = "kesherd";
  assert.deepEqual([state().on, state().switchable], [true, true]);
  // Once ready, the same slot waits for the task runner.
  const ready = RUST_GROUPS.map((g) => (g.id === "agents" ? { ...g, ready: true } : g));
  assert.match(setRustOwner(k, "agents", "kesherd", ready, { taskInbox: {} })?.error ?? "", /tasks/);
  assert.equal(setRustOwner(k, "agents", "app", RUST_GROUPS, cfg), undefined);
  assert.equal(state().on, false);
});

test("owners: chat tools are not ready: the card can only turn them off", () => {
  const k = settings(true);
  const state = () => rustGroupStates(k).find((g) => g.id === "tools")!;
  assert.equal(setRustOwner(k, "tools", "kesherd")?.status, 409);
  assert.deepEqual([state().on, state().switchable, k.owners], [false, false, {}]);
  // Set by hand in config.json: shown on, with the switch there to turn it off, and only with the main toggle.
  k.owners["tools"] = "kesherd";
  assert.deepEqual([state().on, state().switchable], [true, true]);
  assert.equal(rustGroupStates({ ...settings(false), owners: { tools: "kesherd" } }).find((g) => g.id === "tools")!.on, false);
  assert.equal(setRustOwner(k, "tools", "app"), undefined);
  assert.deepEqual([state().on, state().switchable, k.owners], [false, false, { tools: "app" }]);
});

test("games named in config.json by hand shows as on and can only be turned off", () => {
  const kesherd = { ...settings(true), owners: { games: "kesherd" } as Record<string, string> };
  const games = (k: typeof kesherd) => rustGroupStates(k).find((g) => g.id === "games")!;
  assert.deepEqual([games(kesherd).on, games(kesherd).ready, games(kesherd).switchable], [true, false, true]);
  assert.equal(games({ ...kesherd, enabled: false }).on, false);
  assert.equal(setRustOwner(kesherd, "games", "kesherd")?.status, 409);
  assert.equal(setRustOwner(kesherd, "games", "app"), undefined);
  assert.equal(kesherd.owners.games, "app");
  assert.equal(games(kesherd).on, false);
});
