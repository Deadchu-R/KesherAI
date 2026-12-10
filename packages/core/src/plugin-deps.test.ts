import assert from "node:assert/strict";
import test from "node:test";
import { checkDependencies, parseDependencies, planInstall, satisfies } from "./plugin-deps.js";

test("dependencies: names, name@market and {name, version} are read; junk and duplicates dropped", () => {
  assert.deepEqual(parseDependencies(["Core", "util@acme", { name: "fmt", version: "^1.2.0" }, "core", 7, "", { version: "1" }]), [
    { name: "core", range: "" },
    { name: "util", range: "", market: "acme" },
    { name: "fmt", range: "^1.2.0" },
  ]);
  assert.deepEqual(parseDependencies("nope"), []);
  assert.equal(parseDependencies(Array.from({ length: 80 }, (_, i) => `p${i}`)).length, 20);
});

test("semver subset: caret, tilde, comparators, wildcards, exact; unreadable means fits", () => {
    assert.ok(satisfies("1.4.0", "^1.2.0"));
    assert.ok(!satisfies("2.0.0", "^1.2.0"));
    assert.ok(!satisfies("1.1.9", "^1.2.0"));
    assert.ok(!satisfies("0.3.1", "^0.2.0"));
    // ^0.x.y pins the minor (semver: 0.x means no stability until 1.0).
    assert.ok(satisfies("0.1.5", "^0.1.3"));
    assert.ok(!satisfies("0.2.0", "^0.1.3"));
    assert.ok(!satisfies("0.1.2", "^0.1.3"));
  assert.ok(satisfies("1.2.9", "~1.2.0"));
  assert.ok(!satisfies("1.3.0", "~1.2.0"));
  assert.ok(satisfies("1.5.0", ">=1.0.0 <2"));
  assert.ok(!satisfies("2.0.0", ">=1.0.0 <2"));
  assert.ok(satisfies("1.9.9", "1.x"));
  assert.ok(!satisfies("2.0.0", "1.x"));
  assert.ok(satisfies("1.2.3", "1.2.3"));
  assert.ok(!satisfies("1.2.4", "1.2.3"));
  assert.ok(satisfies(undefined, "^9.0.0"));
  assert.ok(satisfies("weird", "^9.0.0"));
  assert.ok(satisfies("1.0.0", "banana"));
  assert.ok(satisfies("1.0.0", ""));
});

test("checkDependencies: ok, missing, disabled, wrong version", () => {
  const rows = checkDependencies(
    parseDependencies(["a", "b", "c", { name: "d", version: "^2.0.0" }]),
    [{ name: "a", version: "1.0.0", enabled: true }, { name: "c", enabled: false }, { name: "d", version: "1.0.0", enabled: true }],
  );
  assert.deepEqual(rows.map((r) => r.state), ["ok", "missing", "disabled", "version"]);
  assert.equal(rows[3]!.have, "1.0.0");
});

test("planInstall: dependencies first, installed ones left out, missing ones named, cycles refused", () => {
  const e = (name: string, ...deps: string[]) => ({ name, dependencies: deps.map((d) => ({ name: d, range: "" })) });
  const p = planInstall("app", [e("app", "lib", "ghost"), e("lib", "base"), e("base")], new Set());
  assert.deepEqual(p.order, ["base", "lib", "app"]);
  assert.deepEqual(p.unavailable, ["ghost"]);
  assert.deepEqual(planInstall("app", [e("app", "lib"), e("lib", "base"), e("base")], new Set(["lib"])).order, ["app"]);
  const c = planInstall("a", [e("a", "b"), e("b", "a")], new Set());
  assert.deepEqual(c.cycle, ["a", "b", "a"]);
  assert.deepEqual(c.order, []);
  const many = Array.from({ length: 14 }, (_, i) => e(`p${i}`, ...(i < 13 ? [`p${i + 1}`] : [])));
  assert.ok(planInstall("p0", many, new Set()).cycle);
});
