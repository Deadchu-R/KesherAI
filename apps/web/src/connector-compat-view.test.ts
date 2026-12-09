import { test } from "node:test";
import assert from "node:assert/strict";
import { compatFromResult, COMPAT_DATA_KIND, kindWords, reasonWords, summaryWords, todoWords, verdictBadge } from "./connector-compat-view.js";
import { BUILT_IN } from "./surfaces.js";

const HEBREW = /[֐-׿]/;

test("every reason and todo code the server sends has Hebrew and English words", () => {
  for (const code of ["unused-parts", "skipped-files", "hook-events", "prompt-hooks", "empty", "dependency-version", "runtime", "signature-invalid", "signature-untrusted", "no-sandbox", "no-tools", "connect-error", "off"]) {
    const w = reasonWords(code, "x");
    assert.ok(HEBREW.test(w.he) && w.en !== code && w.en.length > 5, code);
  }
  for (const code of ["turn-on", "approve-hooks", "approve-servers", "approve-extension", "fill-settings", "install-dependency", "sign-in", "more-access"]) {
    const w = todoWords(code);
    assert.ok(HEBREW.test(w.he) && w.en !== code, code);
  }
  assert.equal(reasonWords("nothing").en, "nothing");
});

test("verdict, kind and summary words", () => {
  assert.deepEqual(["works", "partly", "not"].map((v) => verdictBadge(v as "works").tone), ["good", "warn", "bad"]);
  assert.equal(kindWords("extension").en, "extension");
  assert.equal(summaryWords({ works: 3, partly: 1, not: 0 }).en, "3 work, 1 partly, 0 not");
  assert.match(summaryWords({ works: 0, partly: 0, not: 0 }).en, /No connectors/);
});

test("connector_compat opens the surface (own successful step with a read time only)", () => {
  const ok = compatFromResult("connector_compat", true, { surface: { kind: COMPAT_DATA_KIND, data: { at: 7 } } });
  assert.equal(ok?.id, "connector-compat-7");
  assert.equal(compatFromResult("connector_compat", false, { surface: { kind: COMPAT_DATA_KIND, data: { at: 7 } } }), undefined);
  assert.equal(compatFromResult("other", true, { surface: { kind: COMPAT_DATA_KIND, data: { at: 7 } } }), undefined);
  assert.equal(compatFromResult("connector_compat", true, { surface: { kind: COMPAT_DATA_KIND, data: { at: "x" } } }), undefined);
  const s = BUILT_IN.find((x) => x.id === "connector-compat")!;
  assert.deepEqual(s.kinds, [COMPAT_DATA_KIND]);
  assert.deepEqual(s.tools, ["connector_compat"]);
});
