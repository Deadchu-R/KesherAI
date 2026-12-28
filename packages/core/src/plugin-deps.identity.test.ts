import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { checkDependencies, parseDependencies, planInstall, satisfies, type PlanEntry, type PluginDependency } from "./plugin-deps.js";

/**
 * The golden cases the Rust port (`kesher-core`, `plugin_deps`) must answer alike. The file is checked here; set
 * `KESHER_WRITE_FIXTURES=1` to write it again after the TypeScript changes.
 */
const FIXTURE = fileURLToPath(new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/plugin_deps.jsonl", import.meta.url));

function cases(): string[] {
  const lines: unknown[] = [];

  const raws: unknown[] = [
    ["a", "B@Market", { name: "c@x y", version: " ^1.2.0 " }, { name: 5 }, null, 7, ["nested"], "  ", "@m", "a@", "d@m@n", "A", "--e--", "f g!h", "ünï", "İx"],
    { not: "a list" },
    "text",
    null,
    [],
    [{ name: "x", version: "1".repeat(50) }, { name: "y", version: 3 }, { version: "1.0.0" }, "x@other", "y@Mk_1.2"],
    ["n".repeat(80) + "@" + "m".repeat(80)],
    Array.from({ length: 60 }, (_, i) => `p${i}`),
    [...Array.from({ length: 30 }, () => 1), "late", "later"],
    [{ name: "q", version: " >=1.0 <2﻿" }, { name: "日本語" }, "a b"],
  ];
  for (const raw of raws) lines.push({ fn: "parse", in: raw, out: parseDependencies(raw) });

  const versions = [undefined, "", "1.2.3", "v1.2.3", "0.2.5", "0.0.3", "1.9.0", "2.0.0", "1.2", "1", "1.x", "abc", "3.4.5-beta", "10.0.0", "0.3.0"];
  const ranges = [
    "", "*", "latest", "  ", "1.2.3", "=1.2.3", "1.2", "1", "1.x", "1.*", "x", "*.1", "1.2.x", "^1.2.0", "^1.2", "^1", "^0.2.0", "^0.2", "^0", "^0.0.3", "~1.2.0",
    "~1.2", "~1", ">=1.0.0", ">1.2.3", "<=1.2.3", "<2", "<1.2.3", ">=1.0.0 <2", ">=1 <1.5", ">=2   <3", ">=", "^", "~", "=", "<", ">==1", "foo", "foo ^1.0.0", "v1.2.3",
    ">=v1.0", "^1.2.3-beta", "3.4.5", "1.2.3.4", "0.x", "0.2.x", "99999999999999999999", ">=1.0.0 junk <1.5.0",
  ];
  for (const version of versions) for (const range of ranges) lines.push({ fn: "satisfies", version, range, out: satisfies(version, range) });

  const dep = (name: string, range = "", market?: string): PluginDependency => ({ name, range, ...(market ? { market } : {}) });
  const checks: Array<[PluginDependency[], Array<{ name: string; version?: string; enabled: boolean }>]> = [
    [[dep("a"), dep("b", "^1.0.0"), dep("c", ">=2", "mk"), dep("d", "1.x"), dep("e")], [
      { name: "a", version: "1.0.0", enabled: true },
      { name: "b", version: "2.0.0", enabled: true },
      { name: "c", version: "2.1.0", enabled: false },
      { name: "d", enabled: true },
      { name: "e", version: "", enabled: false },
    ]],
    [[], [{ name: "z", enabled: true }]],
    [[dep("a", "^9")], []],
    [[dep("a", "^1"), dep("a", "^2")], [{ name: "a", version: "1.5.0", enabled: true }]],
  ];
  for (const [deps, installed] of checks) lines.push({ fn: "check", deps, installed, out: checkDependencies(deps, installed) });

  const entry = (name: string, ...deps: string[]): PlanEntry => ({ name, dependencies: deps.map((d) => dep(d)) });
  const chain = Array.from({ length: 13 }, (_, i) => entry(`c${i}`, ...(i < 12 ? [`c${i + 1}`] : [])));
  const plans: Array<[string, PlanEntry[], string[]]> = [
    ["a", [entry("a", "b", "c"), entry("b", "c"), entry("c")], []],
    ["a", [entry("a", "b", "c"), entry("b", "c"), entry("c")], ["c"]],
    ["a", [entry("a", "b", "c"), entry("b", "c"), entry("c")], ["a"]],
    ["a", [entry("a", "b", "ghost"), entry("b", "ghost", "ghost2")], []],
    ["ghost", [entry("a")], []],
    ["a", [entry("a", "b"), entry("b", "c"), entry("c", "a")], []],
    ["a", [entry("a", "a")], []],
    ["a", [entry("a", "b", "c"), entry("b", "d"), entry("c", "d"), entry("d")], []],
    ["a", [entry("a", "b"), entry("a", "c"), entry("b"), entry("c")], []],
    ["a", [entry("a", "b", "x"), entry("b", "a")], []],
    ["c0", chain, []],
    ["c3", chain, []],
    ["c2", chain, []],
    ["c0", chain, ["c5"]],
  ];
  for (const [wanted, entries, installed] of plans) lines.push({ fn: "plan", wanted, entries, installed, out: planInstall(wanted, entries, new Set(installed)) });

  return lines.map((l) => JSON.stringify(l));
}

test("plugin deps golden cases match the file the Rust port reads", () => {
  const text = cases().join("\n") + "\n";
  if (process.env["KESHER_WRITE_FIXTURES"] === "1" || !existsSync(FIXTURE)) writeFileSync(FIXTURE, text);
  assert.equal(readFileSync(FIXTURE, "utf8"), text);
});
