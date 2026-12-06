import { test } from "node:test";
import assert from "node:assert/strict";
import { checkExtensionManifest, checkVersions, type ExtensionManifest } from "./release-check.js";

test("versions: all equal is clean, a stray one is named", () => {
  assert.deepEqual(checkVersions({ root: "0.6.574", core: "0.6.574", web: "0.6.574" }), []);
  const f = checkVersions({ root: "0.6.574", core: "0.6.573", web: "0.6.574" });
  assert.equal(f.length, 1);
  assert.match(f[0].message, /core is 0\.6\.573 but root is 0\.6\.574/);
});

test("versions: missing or malformed is a finding", () => {
  assert.equal(checkVersions({ root: "0.6.574", agent: undefined }).length, 1);
  assert.equal(checkVersions({ root: "v0.6" }).length, 1);
});

const GOOD: ExtensionManifest = {
  manifest_version: 3,
  name: "KesherAI",
  version: "0.2.6",
  description: "A short description.",
  permissions: ["tabs", "storage"],
  optional_permissions: ["debugger"],
  icons: { "16": "i16.png", "48": "i48.png", "128": "i128.png" },
  background: { service_worker: "background.js", scripts: ["background.js"] },
  browser_specific_settings: { gecko: { id: "a@b.c", data_collection_permissions: { required: ["none"] } } },
};
const FILES = ["i16.png", "i48.png", "i128.png", "background.js"];

test("extension: a ready manifest has no findings", () => {
  assert.deepEqual(checkExtensionManifest(GOOD, FILES), []);
});

test("extension: each store problem is reported", () => {
  const messages = (m: ExtensionManifest, files = FILES) => checkExtensionManifest(m, files).map((f) => f.message).join("\n");
  assert.match(messages({ ...GOOD, manifest_version: 2 }), /manifest_version/);
  assert.match(messages({ ...GOOD, host_permissions: ["<all_urls>"] }), /optional_host_permissions/);
  assert.match(messages({ ...GOOD, permissions: ["debugger"] }), /debugger/);
  assert.match(messages({ ...GOOD, icons: { "16": "i16.png" } }), /icons\.48 is missing/);
  assert.match(messages(GOOD, ["i16.png", "i48.png", "i128.png"]), /background file background\.js/);
  assert.match(messages({ ...GOOD, background: { service_worker: "background.js" } }), /both service_worker/);
  assert.match(messages({ ...GOOD, browser_specific_settings: { gecko: { id: "a@b.c" } } }), /data_collection_permissions/);
  assert.match(messages({ ...GOOD, description: "x".repeat(133) }), /description/);
});
