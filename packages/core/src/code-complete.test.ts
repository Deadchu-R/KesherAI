import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanInline, concurrencyGate, inlinePrompt, pickCodeModel } from "./code-complete.js";

/** A registry stand-in: `local/*` runs here, `cloud/*` is a cloud model, anything else is unknown. */
const fakeRegistry = {
  resolve(id: string) {
    if (id.startsWith("local/")) return { provider: { location: "local" }, providerModelId: id } as never;
    if (id.startsWith("cloud/")) return { provider: { location: "cloud" }, providerModelId: id } as never;
    throw new Error("No provider");
  },
};

test("code routes: a caller may name a local model, never a cloud or unknown one (the configured model always works)", () => {
  assert.equal(pickCodeModel(fakeRegistry, undefined, "local/a"), "local/a");
  assert.equal(pickCodeModel(fakeRegistry, "local/b", "local/a"), "local/b");
  assert.equal(pickCodeModel(fakeRegistry, "cloud/x", "local/a"), "local/a");
  assert.equal(pickCodeModel(fakeRegistry, "nope/x", "local/a"), "local/a");
  assert.equal(pickCodeModel(fakeRegistry, 42, "local/a"), "local/a");
  assert.equal(pickCodeModel(fakeRegistry, "local/" + "x".repeat(300), "local/a"), "local/a");
  assert.equal(pickCodeModel(fakeRegistry, "cloud/x", "cloud/x"), "cloud/x");
  assert.equal(pickCodeModel(fakeRegistry, "cloud/x", ""), "", "off stays off: a caller cannot switch a cloud model on");
});

test("code routes: the gate lets only `max` calls run at once and frees a slot once", () => {
  const gate = concurrencyGate(2);
  const a = gate.enter();
  const b = gate.enter();
  assert.ok(a && b);
  assert.equal(gate.enter(), undefined);
  a();
  a();
  assert.ok(gate.enter(), "one slot freed, a double leave frees no second one");
  assert.equal(gate.enter(), undefined);
});

test("inline suggestions: the prompt marks the cursor; the answer loses fences, repeats and extra lines", () => {
  assert.match(inlinePrompt({ language: "csharp", path: "A.cs", prefix: "void Start() {\n    rb.", suffix: "\n}" }), /rb\.<CURSOR>\n\}/);
  assert.equal(cleanInline("```csharp\nAddForce(Vector3.up);\n```", "    rb.", ""), "AddForce(Vector3.up);");
  assert.equal(cleanInline("rb.AddForce(Vector3.up);", "    rb.", ""), "AddForce(Vector3.up);");
  assert.equal(cleanInline("<think>hmm</think>velocity = Vector3.zero;", "rb.", ""), "velocity = Vector3.zero;");
  assert.equal(cleanInline("}", "x = 1;\n", "\n}"), "");
  assert.equal(cleanInline(Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n"), "", "").split("\n").length, 12);
});
