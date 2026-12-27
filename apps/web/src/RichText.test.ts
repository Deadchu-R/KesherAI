import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// The components import ui/Button, which imports a stylesheet node cannot load.
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);

const { isTableRule } = await import("./RichText.js");

test("the line under a table's header is recognised (and other lines are not)", () => {
  assert.ok(isTableRule("|-------|---------------------------|--------------------------|-------|"));
  assert.ok(isTableRule("| :--- | :---: | ---: |"));
  assert.ok(isTableRule("---|---"));
  assert.ok(!isTableRule("---"), "a horizontal rule is not a table");
  assert.ok(!isTableRule("| a | b |"));
});

test("simple TeX reads as text", async () => {
  const { texText } = await import("./RichText.js");
  assert.equal(texText("v = \\Delta x / \\Delta t"), "v = Δx / Δt");
  assert.equal(texText("E = mc^2"), "E = mc²");
  assert.equal(texText("\\frac{a}{b} + x_1"), "(a)/(b) + x₁");
  assert.equal(texText("\\unknown{x}"), "\\unknown{x}");
});

test("a code block written inside a list loses its shared indentation", async () => {
  const { dedent } = await import("./RichText.js");
  assert.equal(dedent("   graph LR\n     A --> B\n"), "graph LR\n  A --> B\n");
  assert.equal(dedent("x\n  y\n"), "x\n  y\n");
});
