import { test } from "node:test";
import assert from "node:assert/strict";
import { checkNiagaraParam, checkNiagaraParams, checkNiagaraScalability } from "./niagara-params.js";

test("a valid parameter of each type passes and User. is stripped", () => {
  assert.deepEqual(checkNiagaraParam({ name: "User.Rate", type: "float", value: 5 }), { ok: true, value: { name: "Rate", type: "float", value: 5 } });
  assert.equal(checkNiagaraParam({ name: "N", type: "int", value: 3 }).ok, true);
  assert.equal(checkNiagaraParam({ name: "On", type: "bool", value: false }).ok, true);
  assert.equal(checkNiagaraParam({ name: "Dir", type: "vector", value: [0, 0, 1] }).ok, true);
  assert.equal(checkNiagaraParam({ name: "Mesh", type: "static_mesh", value: "/Game/Props/SM_Rock" }).ok, true);
});

test("bad names, types and values are refused with a reason", () => {
  assert.equal(checkNiagaraParam({ name: "1x", type: "float", value: 1 }).ok, false);
  assert.equal(checkNiagaraParam({ name: "A", type: "quat", value: 1 }).ok, false);
  assert.equal(checkNiagaraParam({ name: "A", type: "float", value: NaN }).ok, false);
  assert.equal(checkNiagaraParam({ name: "A", type: "int", value: 1.5 }).ok, false);
  assert.equal(checkNiagaraParam({ name: "A", type: "vector", value: [1, 2] }).ok, false);
  assert.equal(checkNiagaraParam({ name: "A", type: "texture", value: "/Game/../Secret" }).ok, false);
  assert.equal(checkNiagaraParam({ name: "A", type: "object", value: "C:/x" }).ok, false);
});

test("an all-zero color is refused because it draws nothing", () => {
  const r = checkNiagaraParam({ name: "Tint", type: "color", value: [0, 0, 0, 0] });
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /draws nothing/);
  assert.equal(checkNiagaraParam({ name: "Tint", type: "color", value: [1, 0.5, 0, 1] }).ok, true);
});

test("a list refuses duplicates (any case), empties and more than 64", () => {
  assert.equal(checkNiagaraParams([{ name: "A", type: "float", value: 1 }, { name: "a", type: "float", value: 2 }]).ok, false);
  assert.equal(checkNiagaraParams([]).ok, false);
  assert.equal(checkNiagaraParams(Array.from({ length: 65 }, (_, i) => ({ name: `P${i}`, type: "float", value: 1 }))).ok, false);
  assert.equal(checkNiagaraParams([{ name: "A", type: "float", value: 1 }, { name: "B", type: "bool", value: true }]).ok, true);
});

test("scalability checks ranges and unknown keys", () => {
  assert.deepEqual(checkNiagaraScalability({ cullDistance: 5000, maxParticles: 500, significance: "low", gpu: false }), { ok: true, value: { cullDistance: 5000, maxParticles: 500, significance: "low", gpu: false } });
  assert.equal(checkNiagaraScalability({ maxParticles: 0 }).ok, false);
  assert.equal(checkNiagaraScalability({ cullDistance: -1 }).ok, false);
  assert.equal(checkNiagaraScalability({ cull: 5 }).ok, false);
});
