import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCommitIdentities, checkExtensionManifest, checkPersonalData, checkVersions, type ExtensionManifest } from "./release-check.js";

test("personal data: real email and home path are found, placeholders and tests are not", () => {
  const f = checkPersonalData([
    { path: "docs/a.md", text: "ok\nmail jane.doe@gmail.com here\nC:\\Users\\jdoe\\x" },
    { path: "docs/b.md", text: "name@gmail.com, C:\\\\Users\\\\me\\\\x, /home/runner/work, /home/user/x" },
    { path: "src/c.test.ts", text: "jane.doe@gmail.com /home/jdoe/x" },
    { path: "vendor/d.js", text: "jane.doe@gmail.com" },
  ]);
  assert.equal(f.length, 2);
  assert.match(f[0].message, /^docs\/a\.md:2 .*email/);
  assert.match(f[1].message, /^docs\/a\.md:3 .*home path/);
  assert.ok(!f.some((x) => x.message.includes("jane") || x.message.includes("jdoe")), "the value is never repeated");
});

test("commit identities: only no-reply addresses are clean", () => {
  assert.deepEqual(checkCommitIdentities(["noreply@anthropic.com", "kesherai@noreply.invalid", "", "123+a@users.noreply.github.com"]), []);
  const f = checkCommitIdentities(["jane@gmail.com", "jane@gmail.com", "noreply@anthropic.com"]);
  assert.equal(f.length, 1);
  assert.match(f[0].message, /^1 commit/);
});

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
