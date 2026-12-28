/** Golden cases for plugin_updates.rs (CX2.3): plugin-auto-update.ts and component-updates.ts. Made-up data only. */
import { clampHours, PluginAutoUpdater, runAutoUpdate } from "../../../packages/core/src/plugin-auto-update.js";
import { ComponentUpdates, planPluginUpdates, pluginNeedsUpdate, type EngineKind, type PluginProject } from "../../../packages/core/src/component-updates.js";
import { compareVersions } from "../../../packages/shared/src/update-helpers.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

const versions = ["1.2.3", "v1.2.3", "1.2", "1.10.0", "1.9", "0.1.33-ue4.27", "abc", "", "1..2", "2.0.0-beta.1", " 3", "-1", "1.2.3.4"];
for (const a of versions) for (const b of versions) add("compare", [a, b], Math.sign(compareVersions(a, b)));
for (const have of [null, ...versions, "1.2.", ".1", "1-", "-"]) for (const latest of ["1.2.3", "0.1.33"]) add("needs", [have, latest], pluginNeedsUpdate(have, latest));
for (const h of [null, "5", 0, -3, 1, 1.4, 1.5, 2.5, 24, 719.6, 100000]) add("hours", h, clampHours(h));

const fail = (m: string) => {
  throw new Error(m);
};
const markets = [
  { name: "one", plugins: [{ name: "a", installed: true, update: true }, { name: "b", installed: false, update: true }, { name: "c", installed: true, update: false }] },
  { name: "broken", plugins: [{ name: "a", installed: true, update: true }, { name: "pinned", installed: true, update: true }, { name: "bad", installed: true, update: true }] },
];
const store = (list: boolean) =>
  ({
    marketplaces: async () => (list ? markets : fail("made up")),
    refreshMarketplace: async (n: string) => (n === "broken" ? fail("x".repeat(300)) : undefined),
    update: async (n: string) => (n === "bad" ? fail("no") : n === "pinned" ? undefined : {}),
  }) as never;
for (const list of [true, false]) add("auto", list, await runAutoUpdate(store(list), () => 1000));
const updater = new PluginAutoUpdater(store(true), () => ({ autoUpdate: true, autoUpdateHours: 1 }), () => 7);
await updater.runNow();
add("last", null, updater.lastResult());

const p = (engine: EngineKind, name: string, have: string | null, open?: boolean): PluginProject => ({ engine, name, path: `/example/${name}`, have, latest: "1.2.0", ...(open === undefined ? {} : { open }) });
const projects = [p("unity", "old-closed", "1.0.0", false), p("unity", "old-open", "1.0.0", true), p("unity", "old-unknown", "1.1"), p("unity", "none", null, false), p("unity", "current", "1.2.0", false), p("unity", "newer", "1.3.0", false), p("unity", "converted", "0.1.33-ue4.27", false), p("unity", "odd", "dev", false)];
const planned = planPluginUpdates(projects);
add("plan", projects, { update: planned.update.map((x) => x.name), waiting: planned.waiting.map((x) => x.name) });

const components = new ComponentUpdates();
components.register({ engine: "unity", list: async () => projects, update: async () => undefined });
components.register({ engine: "unreal", list: async () => [p("unreal", "u", "1.0.0", false), p("unreal", "w", "1.0.0", true)], update: async () => fail("made up") });
components.register({ engine: "godot", list: async () => fail("made up"), update: async () => undefined });
add("view", null, await components.view());
add("idle", 99, await components.runIdle(99));

writeGolden("plugin-updates", cases);
