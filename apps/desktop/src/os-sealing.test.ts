import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { asideName, keyFiles, refusingBox, sealingVerdict } from "./os-sealing.js";
import { hybridBox } from "./server-secrets.js";

test("Linux: only a real keyring seals; basic_text or none fails closed", () => {
  assert.deepEqual(sealingVerdict({ platform: "linux", available: true, backend: "gnome_libsecret" }), { ok: true });
  assert.deepEqual(sealingVerdict({ platform: "linux", available: true, backend: "kwallet6" }), { ok: true });
  for (const v of [
    sealingVerdict({ platform: "linux", available: true, backend: "basic_text" }),
    sealingVerdict({ platform: "linux", available: true, backend: "unknown" }),
    sealingVerdict({ platform: "linux", available: false }),
  ]) {
    assert.equal(v.ok, false);
    assert.equal(!v.ok && v.failClosed, true);
  }
});

test("Windows and macOS: safeStorage when available, else the old way (not fail closed)", () => {
  assert.deepEqual(sealingVerdict({ platform: "win32", available: true }), { ok: true });
  assert.deepEqual(sealingVerdict({ platform: "darwin", available: true }), { ok: true });
  const off = sealingVerdict({ platform: "darwin", available: false });
  assert.equal(!off.ok && off.failClosed, false);
});

test("a refusing box never seals, and opens old texts only when given a way", () => {
  const box = refusingBox("no keyring");
  assert.equal(box.refuses, "no keyring");
  assert.throws(() => box.seal("sk"), /no keyring/);
  assert.throws(() => box.unseal("x"));
  assert.equal(refusingBox("r", (t) => `open:${t}`).unseal("x"), "open:x");
});

test("a token far over 2,560 bytes (the Credential Manager limit) round-trips through the file box", () => {
  const token = randomBytes(6000).toString("base64");
  const box = hybridBox({ key: randomBytes(32), legacyUnseal: () => { throw new Error("no"); } });
  assert.equal(box.unseal(box.seal(token)), token);
});

test("server key files: an unreadable key is set aside, never overwritten", () => {
  assert.deepEqual(keyFiles("k"), ["k", "k.old"]);
  assert.equal(asideName("k", false), "k.old");
  assert.equal(asideName("k", true, 5), "k.old-5");
});
