/** Identity cases of the Rust port of `plugin-update-tool.ts` (made-up data). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pluginUpdateText, pluginUpdateTools, type PluginUpdateDeps } from "./plugin-update-tool.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

type Settings = { autoUpdate: boolean; autoUpdateHours: number };
type Markets = Awaited<ReturnType<PluginUpdateDeps["marketplaces"]>>;
type Last = ReturnType<PluginUpdateDeps["last"]>;

const settings: Settings[] = [
  { autoUpdate: false, autoUpdateHours: 24 },
  { autoUpdate: true, autoUpdateHours: 6 },
  { autoUpdate: true, autoUpdateHours: 0 },
  { autoUpdate: true, autoUpdateHours: 1.5 },
  { autoUpdate: true, autoUpdateHours: -2 },
  { autoUpdate: true, autoUpdateHours: 1e21 },
  { autoUpdate: true, autoUpdateHours: 0.1 + 0.2 },
];

const lasts: Array<Last | null> = [
  null,
  { at: 0, refreshed: [], updated: [], failed: [] },
  { at: 1, refreshed: ["m"], updated: ["a"], failed: [{ name: "b", reason: "x" }] },
  { at: 2, refreshed: [], updated: ["א", "ב", ""], failed: [{ name: "תוסף", reason: "נכשל" }, { name: "", reason: "" }] },
];

const waitings: string[][] = [[], ["c", "d"], ["a"], [""], ["", ""], ["תוסף בדיקה", "plugin, with comma"], ["line\nbreak", "\"quoted\""]];

const p = (name: string, installed = true, update = true) => ({ name, installed, update });

const markets: Array<Markets | null> = [
  null,
  [],
  [{ plugins: [] }],
  [{ plugins: [p("a"), p("b", false)] }, { plugins: [p("a")] }],
  [{ plugins: [p("x", true, false), p("y", false, false)] }],
  [{ plugins: [p("z"), p("תוסף"), p("z"), p("")] }, { plugins: [p("א"), p("תוסף"), p("")] }],
  [{ plugins: [p("A"), p("a"), p("late", true, false)] }, { plugins: [p("late")] }],
];

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [{ kind: "specs", out: pluginUpdateTools({} as PluginUpdateDeps) }];
  for (const s of settings) for (const last of lasts) out.push({ kind: "text", settings: s, last, waiting: ["c"], out: pluginUpdateText(s, last ?? undefined, ["c"]) });
  for (const waiting of waitings) out.push({ kind: "text", settings: settings[1], last: null, waiting, out: pluginUpdateText(settings[1]!, undefined, waiting) });
  for (const [i, list] of markets.entries()) {
    const s = settings[i % settings.length]!;
    const last = lasts[i % lasts.length]!;
    const now = i === 0 ? 0 : 1_700_000_000_000 + i;
    const [tool] = pluginUpdateTools({
      settings: () => s,
      last: () => last ?? undefined,
      marketplaces: async () => {
        if (!list) throw new Error("store unreadable");
        return list;
      },
      now: () => now,
    });
    out.push({ kind: "run", settings: s, last, markets: list, now, out: await tool!.run({}, {} as never) });
  }
  return out;
}

test("plugin_update_tool: the golden cases", async () => {
  const all = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("plugin_update_tool", all);
  assert.deepEqual(
    readGolden("plugin_update_tool").map((c) => JSON.stringify(c)),
    all.map((c) => JSON.stringify(c)),
  );
});
