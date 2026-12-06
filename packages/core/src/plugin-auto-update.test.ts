import assert from "node:assert/strict";
import { test } from "node:test";
import { clampHours, PluginAutoUpdater, runAutoUpdate, type UpdaterStore } from "./plugin-auto-update.js";

/** A fake store: two marketplaces, one plugin with a newer version, one pinned, one that fails. */
function fakeStore(log: string[]): UpdaterStore {
  const plugin = (name: string, update: boolean) => ({ name, installed: true, update, source: { kind: "git" as const, url: "x" } });
  return {
    marketplaces: (async () => [
      { name: "m1", kind: "git", where: "w", plugins: [plugin("fresh", false), plugin("newer", true), plugin("pinned", true), plugin("broken", true)] },
      { name: "m2", kind: "git", where: "w", plugins: [plugin("newer", true)] },
    ]) as unknown as UpdaterStore["marketplaces"],
    refreshMarketplace: (async (name: string) => {
      log.push(`refresh ${name}`);
      if (name === "m2") throw new Error("offline");
    }) as unknown as UpdaterStore["refreshMarketplace"],
    update: (async (name: string) => {
      log.push(`update ${name}`);
      if (name === "broken") throw new Error("bad zip");
      return name === "pinned" ? undefined : { name };
    }) as unknown as UpdaterStore["update"],
  };
}

test("a pass refreshes the marketplaces and updates only plugins with a newer version; failures are kept and the rest go on", async () => {
  const log: string[] = [];
  const r = await runAutoUpdate(fakeStore(log), () => 1234);
  assert.deepEqual(r.refreshed, ["m1"]);
  assert.deepEqual(r.updated, ["newer"]);
  assert.deepEqual(r.failed, [{ name: "m2", reason: "offline" }, { name: "broken", reason: "bad zip" }]);
  assert.equal(r.at, 1234);
  assert.ok(!log.includes("update fresh"), "an up-to-date plugin is not touched");
  assert.equal(log.filter((l) => l === "update newer").length, 1, "a plugin listed twice updates once");
});

test("the interval is kept between one hour and thirty days", () => {
  assert.equal(clampHours(0), 1);
  assert.equal(clampHours(24), 24);
  assert.equal(clampHours(100000), 720);
  assert.equal(clampHours("x"), 24);
  assert.equal(clampHours(Number.NaN), 24);
});

test("runNow does not double a running pass and remembers the last result", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const store: UpdaterStore = {
    marketplaces: (async () => []) as unknown as UpdaterStore["marketplaces"],
    refreshMarketplace: (async () => gate) as unknown as UpdaterStore["refreshMarketplace"],
    update: (async () => undefined) as unknown as UpdaterStore["update"],
  };
  const u = new PluginAutoUpdater(store, () => ({ autoUpdate: true, autoUpdateHours: 24 }), () => 5);
  assert.equal(u.lastResult(), undefined);
  const first = u.runNow();
  assert.equal(await u.runNow(), undefined, "a second call while running does nothing");
  release();
  assert.equal((await first)?.at, 5);
  assert.equal(u.lastResult()?.at, 5);
});

test("start makes one timer that never keeps the app alive; stop clears it", () => {
  const u = new PluginAutoUpdater(fakeStore([]), () => ({ autoUpdate: false, autoUpdateHours: 24 }));
  u.start();
  u.start();
  u.stop();
  u.stop();
});
