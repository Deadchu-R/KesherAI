import assert from "node:assert/strict";
import test from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { checkDependencies, parseDependencies, planInstall, satisfies, type PlanEntry } from "./plugin-deps.js";

test("plugin dependency results match the Rust port fixture", () => {
  const e = (name: string, ...deps: string[]): PlanEntry => ({
    name,
    dependencies: deps.map((d) => ({ name: d, range: "" })),
  });
  const chain = (length: number) => Array.from({ length }, (_, i) =>
    e(`p${i}`, ...(i + 1 < length ? [`p${i + 1}`] : [])));
  const cases = [
    ...[
      ["Core", "util@acme", { name: "fmt", version: "^1.2.0" }, "core", 7, "", { version: "1" }],
      "nope", null, {}, [],
      Array.from({ length: 80 }, (_, i) => `p${i}`),
      [...Array.from({ length: 40 }, () => null), "past-limit"],
      ["שלום", "-A שלום B-@שוק", "x@@ignored", "x@later", "KelvinK", "foo @ Main Shop ",
        { name: "unicode", version: " עברית " }, { name: "numeric", version: 2 }, ["nested"]],
      [`${"a".repeat(65)}@${"b".repeat(65)}`, { name: "long", version: "ג".repeat(45) }],
    ].map((raw) => ({ op: "parse", input: { raw }, result: parseDependencies(raw) })),
    ...([
      ["1.4.0", "^1.2.0"], ["2.0.0", "^1.2.0"], ["1.1.9", "^1.2.0"], ["0.3.1", "^0.2.0"],
      ["0.2.9", "^0.2"], ["0.3.1", "^0"], ["1.2.9", "~1.2.0"], ["1.3.0", "~1.2.0"],
      ["1.1.0", "~1"], ["1.5.0", ">=1.0.0 <2"], ["2.0.0", ">=1.0.0 <2"],
      ["1.0.0", ">1"], ["1.0.1", ">1"], ["1.0.0", "<=1"], ["1.1.0", "<=1"],
      ["1.9.9", "1.x"], ["2.0.0", "1.x"], ["1.8.3", "1.X.3"], ["1.2.9", "1.2.*"],
      ["1.3.0", "1.2.*"], ["1.7.8", "1"], ["1.2.9", "=1.2"], ["1.3.0", "=1.2"],
      ["1.2.3", "1.2.3"], ["1.2.4", "1.2.3"], [" V1.2.3-beta ", "=v1.2.3"],
      [undefined, "^9.0.0"], ["", "^9.0.0"], ["weird", "^9.0.0"], ["1.0.0", "banana"],
      ["1.0.0", ""], ["1.0.0", " * "], ["1.0.0", "latest"], ["1.0.0", "שלום"],
      ["1.5.0", ">=1\u00a0<2"], ["2.0.0", "< 2"], ["1.5.0", "1 || 2"],
      ["1.0.0", "١.٢.٣"], ["9007199254740993.0.0", "=9007199254740992.0.0"],
    ] satisfies [string | undefined, string][]).map(([version, range]) =>
      ({ op: "satisfies", input: { version, range }, result: satisfies(version, range) })),
    ...[
      {
        deps: parseDependencies(["a", "b", "c", { name: "d", version: "^2.0.0" }]),
        installed: [{ name: "a", version: "1.0.0", enabled: true }, { name: "c", enabled: false }, { name: "d", version: "1.0.0", enabled: true }],
      },
      {
        deps: parseDependencies([{ name: "a@שוק", version: "^2" }, "b", "c"]),
        installed: [{ name: "a", version: "1", enabled: false }, { name: "a", version: "2", enabled: true },
          { name: "b", version: "", enabled: true }, { name: "C", enabled: true }],
      },
      { deps: [], installed: [] },
      { deps: parseDependencies(["a"]), installed: [] },
    ].map((input) => ({ op: "check", input, result: checkDependencies(input.deps, input.installed) })),
    ...([
      ["app", [e("app", "lib", "ghost"), e("lib", "base"), e("base")], []],
      ["app", [e("app", "lib"), e("lib", "base"), e("base")], ["lib"]],
      ["a", [e("a", "b"), e("b", "a")], []],
      ["p0", chain(14), []], ["p0", chain(10), []], ["p0", chain(11), []],
      ["", [], []], ["שלום", [e("שלום")], []], ["app", [], ["app"]],
      ["app", [e("app", "gone", "leaf", "gone", "a", "later"), e("leaf"), e("a", "a")], []],
      ["app", [e("app", "left", "right"), e("left", "base"), e("right", "base"), e("base")], []],
      ["app", [e("app", "old"), e("app", "new"), e("new")], []],
    ] satisfies [string, PlanEntry[], string[]][]).map(([wanted, entries, installed]) =>
      ({ op: "plan", input: { wanted, entries, installed }, result: planInstall(wanted, entries, new Set(installed)) })),
  ];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("plugin_deps", cases);
  assert.equal(JSON.stringify(readGolden("plugin_deps")), JSON.stringify(cases));
});
