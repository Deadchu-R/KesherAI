import assert from "node:assert/strict";
import test from "node:test";
import { chooseSecretBackend, guardSecretBox, KEYRING_MAX_BYTES } from "./secret-policy.js";

test("windows: large tokens go to a DPAPI file", () => {
  assert.equal(chooseSecretBackend({ bytes: KEYRING_MAX_BYTES, platform: "win32" }), "keyring");
  assert.equal(chooseSecretBackend({ bytes: KEYRING_MAX_BYTES + 1, platform: "win32" }), "dpapi-file");
});

test("linux: basic_text is refused", () => {
  assert.throws(() => chooseSecretBackend({ bytes: 10, platform: "linux", linuxBackend: "basic_text" }));
  assert.equal(chooseSecretBackend({ bytes: 5000, platform: "linux", linuxBackend: "gnome_libsecret" }), "keyring");
});

test("guarded box refuses on basic_text", () => {
  const box = guardSecretBox({ seal: (t) => t, unseal: (t) => t }, { platform: "linux", linuxBackend: "basic_text" });
  assert.throws(() => box.seal("x"));
  assert.equal(box.unseal("y"), "y");
});
