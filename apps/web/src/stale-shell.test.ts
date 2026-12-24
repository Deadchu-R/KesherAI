import { test } from "node:test";
import assert from "node:assert/strict";
import { RELOAD_WINDOW_MS, clearShell, computerAnswers, isChunkError, reloadOnce, versionChanged, type FlagStore } from "./stale-shell.js";

const memory = (): FlagStore => {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
};

test("reloadOnce allows one reload per window, then refuses until the window passes", () => {
  const store = memory();
  assert.equal(reloadOnce(store, 1_000_000), true);
  assert.equal(reloadOnce(store, 1_000_000 + RELOAD_WINDOW_MS - 1), false);
  assert.equal(reloadOnce(store, 1_000_000 + RELOAD_WINDOW_MS), true);
});

test("reloadOnce still allows a reload without storage or with broken storage", () => {
  assert.equal(reloadOnce(undefined, 5_000_000), true);
  const broken: FlagStore = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
  assert.equal(reloadOnce(broken, 5_000_000), true);
});

test("versionChanged only when both versions are known and differ", () => {
  assert.equal(versionChanged("0.6.545", "0.6.546"), true);
  assert.equal(versionChanged("0.6.546", "0.6.546"), false);
  assert.equal(versionChanged("", "0.6.546"), false);
  assert.equal(versionChanged("0.6.546", undefined), false);
});

test("isChunkError knows the browsers' messages for a missing code file", () => {
  assert.ok(isChunkError("Failed to fetch dynamically imported module: http://pc/assets/Page-ab12.js"));
  assert.ok(isChunkError("Importing a module script failed."));
  assert.ok(isChunkError("ChunkLoadError: Loading chunk 7 failed"));
  assert.ok(!isChunkError("Cannot read properties of undefined"));
});

test("computerAnswers: an answer counts, a dead link or no network does not", async () => {
  const answer = (status: number): typeof fetch => () => Promise.resolve(new Response("", { status }));
  assert.equal(await computerAnswers(answer(200)), true);
  assert.equal(await computerAnswers(answer(401)), true);
  assert.equal(await computerAnswers(answer(530)), false);
  assert.equal(await computerAnswers(() => Promise.reject(new TypeError("offline"))), false);
});

test("clearShell keeps the offline copies while the computer is away", async () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, "caches");
  const deleted: string[] = [];
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { keys: async () => ["shell"], delete: async (k: string) => void deleted.push(k) } });
  try {
    await clearShell(async () => false);
    assert.deepEqual(deleted, []);
    await clearShell(async () => true);
    assert.deepEqual(deleted, ["shell"]);
  } finally {
    if (before) Object.defineProperty(globalThis, "caches", before);
    else Reflect.deleteProperty(globalThis, "caches");
  }
});
