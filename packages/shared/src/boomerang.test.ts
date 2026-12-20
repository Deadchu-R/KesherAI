import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOMERANG_SUMMARY_MAX, boomerangText, parseBoomerang, toBoomerang, validateBoomerang } from "./boomerang.js";

test("boomerang: a good return passes and Windows paths become /", () => {
  const r = validateBoomerang({ status: "done", summary: " Fixed it ", files: ["src\\a.ts", "b.md"], next: "run tests" });
  assert.deepEqual(r, { ok: true, value: { status: "done", summary: "Fixed it", files: ["src/a.ts", "b.md"], next: "run tests" } });
});

test("boomerang: bad shapes are refused with reasons", () => {
  assert.deepEqual(validateBoomerang([]), { ok: false, errors: ["not an object"] });
  const r = validateBoomerang({ status: "ok", summary: "x".repeat(BOOMERANG_SUMMARY_MAX + 1), files: ["../etc", "C:\\x", "/abs"], extra: 1 });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.ok(r.errors.includes('unknown key "extra"'));
    assert.ok(r.errors.some((e) => e.startsWith("status")));
    assert.ok(r.errors.some((e) => e.startsWith("summary is longer")));
    assert.equal(r.errors.filter((e) => e.startsWith("bad file path")).length, 3);
  }
  assert.equal(validateBoomerang({ status: "done", summary: "s" }).ok, false);
});

test("boomerang: parse finds the last JSON object, fenced or bare", () => {
  assert.deepEqual(parseBoomerang('Work log…\n```json\n{"status":"partial","summary":"half","files":[]}\n```'), { status: "partial", summary: "half", files: [] });
  assert.deepEqual(parseBoomerang('done. {"status":"done","summary":"all","files":["a.ts"]}'), { status: "done", summary: "all", files: ["a.ts"] });
  assert.equal(parseBoomerang("no json here"), undefined);
  assert.equal(parseBoomerang('{"status":"nope","summary":"x","files":[]}'), undefined);
});

test("boomerang: any text becomes a short return; the transcript is cut", () => {
  const long = "step\n".repeat(1000);
  const r = toBoomerang(long, "done", ["x\\y.ts"]);
  assert.equal(r.summary.length, BOOMERANG_SUMMARY_MAX);
  assert.deepEqual(r.files, ["x/y.ts"]);
  assert.equal(toBoomerang("", "failed").summary, "(no answer)");
  assert.deepEqual(toBoomerang('{"status":"done","summary":"s","files":[]}', "failed", ["f.ts"]).files, ["f.ts"]);
  assert.equal(boomerangText({ status: "done", summary: "S", files: [], next: "N" }), "Status: done\nS\nFiles: none\nNext: N");
});
