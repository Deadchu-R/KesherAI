import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import type { ModelInfo } from "@kesher/shared";
import { ProviderRegistry } from "./registry.js";
import type { Provider, ProviderFactory } from "./provider.js";

const echoFactory: ProviderFactory = {
  type: "echo",
  displayName: "Echo",
  categories: ["chat"],
  create: (config): Provider => ({
    id: config.id,
    name: "Echo",
    location: "local",
    capabilities: { chat: true },
    checkHealth: async () => true,
    listModels: async () => [
      { id: `${config.id}/m`, providerId: config.id, providerModelId: "m", name: "m", category: "chat", location: "local" },
    ],
  }),
};

const brokenFactory: ProviderFactory = {
  ...echoFactory,
  type: "broken",
  create: (config) => ({ ...echoFactory.create(config), listModels: async () => { throw new Error("offline"); } }),
};

test("registry routes model ids and isolates failing providers", async () => {
  const reg = new ProviderRegistry();
  reg.registerFactory(echoFactory);
  reg.registerFactory(brokenFactory);
  reg.add({ id: "a", type: "echo" });
  reg.add({ id: "b", type: "broken" });

  const listing = await reg.listAllModels();
  assert.deepEqual(listing.models.map((m) => m.id), ["a/m"]);
  assert.deepEqual(listing.errors, [{ providerId: "b", message: "offline" }]);

  const { provider, providerModelId } = reg.resolve("a/m");
  assert.equal(provider.id, "a");
  assert.equal(providerModelId, "m");
  assert.throws(() => reg.resolve("missing/m"));
});

test("no single provider is needed: none, one, or the local ones removed all work", async () => {
  const reg = new ProviderRegistry();
  reg.registerFactory(echoFactory);
  // Nothing set up: an empty list, no error, and a clear line when a model of a missing provider is asked for.
  assert.deepEqual(await reg.listAllModels(), { models: [], errors: [] });
  assert.throws(() => reg.resolve("ollama/qwen"), /No provider "ollama"/);
  // Local and cloud side by side; removing the local ones leaves the rest fully working.
  reg.add({ id: "ollama", type: "echo" });
  reg.add({ id: "lmstudio", type: "echo" });
  reg.add({ id: "cloud", type: "echo" });
  assert.equal((await reg.listAllModels()).models.length, 3);
  assert.equal(reg.remove("ollama"), true);
  assert.equal(reg.remove("lmstudio"), true);
  assert.deepEqual((await reg.listAllModels()).models.map((m) => m.id), ["cloud/m"]);
  assert.equal(reg.resolve("cloud/m").provider.id, "cloud");
  // Removing one that is not there is quiet.
  assert.equal(reg.remove("ollama"), false);
});

test("registry rejects bad ids and unknown types", () => {
  const reg = new ProviderRegistry();
  reg.registerFactory(echoFactory);
  assert.throws(() => reg.add({ id: "has/slash", type: "echo" }));
  assert.throws(() => reg.add({ id: "ok", type: "nope" }));
  assert.throws(() => reg.registerFactory(echoFactory));
});

test("another computer's models show at once from the last list; a computer that went to sleep is not waited on", async () => {
  let asked = 0;
  const reg = new ProviderRegistry();
  reg.registerFactory({
    ...echoFactory,
    type: "slow-server",
    create: (config) => ({
      ...echoFactory.create(config),
      location: "server",
      listModels: async () => {
        // A second question to the computer is never answered: a list that waited on it would not come back.
        if (++asked > 1) await new Promise(() => undefined);
        return [{ id: `${config.id}/big`, providerId: config.id, providerModelId: "big", name: "big", category: "chat", location: "server" }];
      },
    }),
  });
  reg.add({ id: "pc", type: "slow-server" });
  assert.deepEqual((await reg.listAllModels()).models.map((m) => m.id), ["pc/big"]);
  assert.equal(asked, 1);
  assert.deepEqual((await reg.listAllModels()).models.map((m) => m.id), ["pc/big"], "served from the last list without waiting");
  assert.equal(asked, 1);
  reg.setAway("pc", "PC went to sleep");
  const away = await reg.listAllModels();
  assert.deepEqual(away.models, []);
  assert.deepEqual(away.errors, [{ providerId: "pc", message: "PC went to sleep" }]);
  reg.setAway("pc", undefined);
  assert.equal((await reg.listAllModels()).models.length, 1);
});

const cachedFirst = { cachedFirst: true };
const cloudModel: ModelInfo = {
  id: "cloud/m", providerId: "cloud", providerModelId: "m", name: "m", category: "chat", location: "cloud",
};

function cloudRegistry(listModels: Provider["listModels"]): ProviderRegistry {
  const reg = new ProviderRegistry();
  reg.registerFactory({
    ...echoFactory,
    create: (config) => ({ ...echoFactory.create(config), location: config.location ?? "cloud", listModels }),
  });
  reg.add({ id: "cloud", type: "echo" });
  return reg;
}

test("cached-first lists refresh once in the background after 30 seconds and fetch live at 10 minutes", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const fresh = { ...cloudModel, name: "refreshed" };
  const refresh = Promise.withResolvers<ModelInfo[]>();
  const list = t.mock.fn(async () => [cloudModel]);
  list.mock.mockImplementationOnce(() => refresh.promise, 1);
  const reg = cloudRegistry(list);
  const get = () => reg.listAllModels(undefined, cachedFirst);

  assert.deepEqual((await get()).models, [cloudModel]);
  now = 30_000;
  assert.deepEqual((await get()).models, [cloudModel]);
  assert.equal(list.mock.callCount(), 1);
  now++;
  assert.deepEqual((await get()).models, [cloudModel]);
  assert.deepEqual((await get()).models, [cloudModel]);
  assert.equal(list.mock.callCount(), 2);
  refresh.resolve([fresh]);
  await setImmediate();
  assert.deepEqual((await get()).models, [fresh]);

  now += 10 * 60_000;
  assert.deepEqual((await get()).models, [cloudModel]);
  assert.equal(list.mock.callCount(), 3);
});

test("default listing still asks cloud providers and refreshes server lists after a minute", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const list = t.mock.fn(async () => [cloudModel]);
  const reg = cloudRegistry(list);
  await reg.listAllModels();
  await reg.listAllModels();
  assert.equal(list.mock.callCount(), 2);

  reg.add({ id: "cloud", type: "echo", location: "server" });
  await reg.listAllModels();
  now = 30_001;
  await reg.listAllModels();
  assert.equal(list.mock.callCount(), 3);
  await reg.listAllModels(undefined, cachedFirst);
  assert.equal(list.mock.callCount(), 4);
  await setImmediate();
  now += 60_001;
  await reg.listAllModels();
  assert.equal(list.mock.callCount(), 5);
  await setImmediate();
});

test("cached-first listing honors policy and away status before using or refreshing a list", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const list = t.mock.fn(async () => [cloudModel]);
  const reg = cloudRegistry(list);
  const get = () => reg.listAllModels(undefined, cachedFirst);
  await get();
  now = 30_001;
  reg.setAway("cloud", "Computer is asleep");
  reg.setPolicy(() => false);
  assert.deepEqual(await get(), { models: [], errors: [] });
  reg.setPolicy(undefined);
  assert.deepEqual(await get(), { models: [], errors: [{ providerId: "cloud", message: "Computer is asleep" }] });
  assert.equal(list.mock.callCount(), 1);
  reg.setAway("cloud", undefined);
  assert.deepEqual((await get()).models, [cloudModel]);
  assert.equal(list.mock.callCount(), 2);
  await setImmediate();
});

test("replacing, removing and re-adding a provider invalidates its list despite a pending refresh", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const refreshed = Promise.withResolvers<ModelInfo[]>();
  const changed = { ...cloudModel, name: "changed" };
  const list = t.mock.fn(async () => [changed]);
  list.mock.mockImplementationOnce(async () => [cloudModel], 0);
  list.mock.mockImplementationOnce(() => refreshed.promise, 1);
  const reg = cloudRegistry(list);
  const get = () => reg.listAllModels(undefined, cachedFirst);
  assert.deepEqual((await get()).models, [cloudModel]);
  now = 30_001;
  assert.deepEqual((await get()).models, [cloudModel]);
  reg.add({ id: "cloud", type: "echo", name: "Changed settings" });
  assert.deepEqual((await get()).models, [changed]);
  refreshed.resolve([cloudModel]);
  await setImmediate();
  assert.deepEqual((await get()).models, [changed]);

  reg.remove("cloud");
  assert.deepEqual(await get(), { models: [], errors: [] });
  reg.add({ id: "cloud", type: "echo" });
  assert.deepEqual((await get()).models, [changed]);
  assert.equal(list.mock.callCount(), 4);
});

test("a live list from a removed registration cannot populate the replacement's cache", async () => {
  const pending = Promise.withResolvers<ModelInfo[]>();
  const reg = cloudRegistry(() => pending.promise);
  const oldListing = reg.listAllModels();
  reg.remove("cloud");
  reg.add({ id: "cloud", type: "echo" });
  pending.resolve([cloudModel]);
  assert.deepEqual(await oldListing, { models: [], errors: [] });
});

test("cached-first listing sees local installs and deletes immediately and skips local fallback on failure", async () => {
  const local = { ...cloudModel, location: "local" as const };
  let installed: ModelInfo[] = [];
  let offline = false;
  const reg = cloudRegistry(async () => {
    if (offline) throw new Error("offline");
    return installed;
  });
  reg.add({ id: "cloud", type: "echo", location: "local" });
  const get = () => reg.listAllModels(undefined, cachedFirst);
  assert.deepEqual((await get()).models, []);
  installed = [local];
  assert.deepEqual((await get()).models, [local]);
  installed = [];
  assert.deepEqual((await get()).models, []);
  installed = [local];
  await get();
  offline = true;
  assert.deepEqual(await get(), { models: [], errors: [{ providerId: "cloud", message: "offline" }] });
  assert.deepEqual((await reg.listAllModels()).models, [local]);
});

test("withDeadline rejects a call that never settles", async () => {
  const { withDeadline } = await import("./registry.js");
  await assert.rejects(withDeadline(new Promise(() => undefined), 20, "stuck"), /stuck did not answer/);
  assert.equal(await withDeadline(Promise.resolve(3), 20, "fast"), 3);
});
