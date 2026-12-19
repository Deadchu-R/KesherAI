import assert from "node:assert/strict";
import test from "node:test";
import { ctxLabel, kvGb, suggestLine } from "./kv-profile-text";

test("context labels and sizes read as people say them", () => {
  assert.equal(ctxLabel(4096), "4K");
  assert.equal(ctxLabel(131072), "128K");
  assert.equal(ctxLabel(1048576), "1M");
  assert.equal(ctxLabel(10000), "10,000");
  assert.equal(kvGb(4 * 1024 ** 3), "4.0 GB");
  assert.equal(kvGb(0.5 * 1024 ** 3), "0.50 GB");
});

test("the suggestion line: 16-bit fits, a smaller type, nothing fits", () => {
  assert.match(suggestLine({ suggest: { type: "f16", context: 32768 }, maxGpuContext: { f16: 65536, q8_0: 1, q4_0: 1 } }).en, /32K at 16-bit stays .*\(up to 64K\)/);
  assert.match(suggestLine({ suggest: { type: "q8_0", context: 32768 }, maxGpuContext: { f16: 20480, q8_0: 1, q4_0: 1 } }).en, /32K at 8-bit\. At 16-bit only up to 20K/);
  assert.match(suggestLine({ suggest: { type: "q4_0", context: 8192 }, maxGpuContext: { f16: 0, q8_0: 0, q4_0: 8192 } }).he, /לא נכנס בכלל/);
  assert.match(suggestLine({ suggest: { type: "f16", context: 0 }, maxGpuContext: { f16: 0, q8_0: 0, q4_0: 0 } }).en, /bigger than the graphics card/);
});
