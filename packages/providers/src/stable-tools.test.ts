import { test } from "node:test";
import assert from "node:assert/strict";
import { sortKeysDeep, stableTools } from "./stable-tools.js";

test("sortKeysDeep sorts object keys at every level and keeps array order", () => {
  const schema = { type: "object", required: ["path", "content"], properties: { path: { type: "string", description: "d" }, content: { type: "string" } } };
  const out = sortKeysDeep(schema);
  assert.equal(JSON.stringify(out), '{"properties":{"content":{"type":"string"},"path":{"description":"d","type":"string"}},"required":["path","content"],"type":"object"}');
  assert.deepEqual(schema.required, ["path", "content"], "the input is not changed");
});

test("sortKeysDeep leaves plain values alone", () => {
  assert.equal(sortKeysDeep(3), 3);
  assert.equal(sortKeysDeep(null), null);
  assert.deepEqual(sortKeysDeep([{ b: 1, a: 2 }]), [{ a: 2, b: 1 }]);
});

test("stableTools gives the same bytes whatever order tools and keys came in", () => {
  const a = [
    { name: "write_file", description: "w", inputSchema: { type: "object", properties: { z: {}, a: {} } } },
    { name: "Read", description: "r", inputSchema: { properties: {}, type: "object" } },
  ];
  const b = [
    { name: "Read", description: "r", inputSchema: { type: "object", properties: {} } },
    { name: "write_file", description: "w", inputSchema: { properties: { a: {}, z: {} }, type: "object" } },
  ];
  assert.equal(JSON.stringify(stableTools(a)), JSON.stringify(stableTools(b)));
  assert.deepEqual(stableTools(a).map((t) => t.name), ["Read", "write_file"], "code-point order, not locale order");
  assert.equal(a[0]!.name, "write_file", "the input list is not reordered");
});
