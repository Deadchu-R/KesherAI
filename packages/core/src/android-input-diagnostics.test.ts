import { test } from "node:test";
import assert from "node:assert/strict";
import { androidInputOem, androidInputStatus } from "./android-input-diagnostics.js";

test("identifies Samsung, Xiaomi HyperOS, and ColorOS from Android properties", () => {
  assert.deepEqual(androidInputOem({ "ro.product.manufacturer": "Samsung" }), {
    manufacturer: "Samsung", guide: "samsung",
  });
  assert.deepEqual(androidInputOem({ "ro.product.brand": "POCO", "ro.mi.os.version.name": "OS2.0" }), {
    manufacturer: "POCO", guide: "hyperos",
  });
  assert.deepEqual(androidInputOem({ "ro.product.manufacturer": "OPPO", "ro.build.version.opporom": "V15.0" }), {
    manufacturer: "OPPO", guide: "coloros",
  });
  assert.deepEqual(androidInputOem({ "ro.product.manufacturer": "Google" }), {
    manufacturer: "Google", guide: "generic",
  });
});

test("detects INJECT_EVENTS in output even when adb reports success", () => {
  const out = "java.lang.SecurityException: Injecting input events requires the INJECT_EVENTS permission";
  assert.equal(androidInputStatus({ code: 0, out }), "inject-events");
  assert.equal(androidInputStatus({ code: 1, out }), "inject-events");
  assert.equal(androidInputStatus({ code: 1, out: "adb: device offline" }), "failed");
  assert.equal(androidInputStatus({ code: 0, out: "java.lang.IllegalStateException" }), "failed");
  assert.equal(androidInputStatus({ code: 0, out: "\r\n" }), "no-error");
});
