import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { buildManifest, canonicalManifest, manifestProblem, MAX_PART_BYTES, partMatches, planPartsUpdate, raisedFloor, signManifest, verifyManifest, vetManifest } from "./parts-manifest.js";

/** A throwaway key pair as raw base64 values, the format the CI secret and the app use. */
function keys() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const priv = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32).toString("base64");
  const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
  return { priv, pub };
}

const files = [
  { name: "core" as const, file: "core-0.7.1.zip", bytes: Buffer.from("core bytes") },
  { name: "ui" as const, file: "ui-0.7.1.zip", bytes: Buffer.from("ui bytes") },
];

test("build, sign, verify; a changed byte or another key fails", () => {
  const { priv, pub } = keys();
  const m = buildManifest("0.7.1", "0.7.0", files);
  const sig = signManifest(m, priv);
  assert.deepEqual(verifyManifest(JSON.stringify(m), sig, pub), m);
  // Re-ordered keys still verify (the signed text is canonical).
  assert.ok(verifyManifest(JSON.stringify({ parts: m.parts, minShell: m.minShell, version: m.version, format: 1 }), sig, pub));
  const tampered = { ...m, parts: [{ ...m.parts[0]!, sha256: "0".repeat(64) }, m.parts[1]!] };
  assert.equal(verifyManifest(JSON.stringify(tampered), sig, pub), undefined);
  assert.equal(verifyManifest(JSON.stringify(m), sig, keys().pub), undefined);
  assert.equal(verifyManifest("not json", sig, pub), undefined);
  assert.equal(verifyManifest(JSON.stringify(m), "!!", pub), undefined);
  assert.equal(verifyManifest(JSON.stringify(m), sig, "AAAA"), undefined);
});

test("manifestProblem refuses unsafe names, repeats and bad numbers", () => {
  const m = buildManifest("0.7.1", "0.7.0", files);
  assert.equal(manifestProblem(m), undefined);
  assert.match(manifestProblem({ ...m, parts: [{ ...m.parts[0]!, file: "../core.zip" }] })!, /file name/);
  assert.match(manifestProblem({ ...m, parts: [{ ...m.parts[0]!, name: "shell" }] })!, /part name/);
  assert.match(manifestProblem({ ...m, parts: [m.parts[0], m.parts[0]] })!, /twice/);
  assert.match(manifestProblem({ ...m, parts: [{ ...m.parts[0]!, size: 0 }] })!, /size/);
  assert.match(manifestProblem({ ...m, parts: [{ ...m.parts[0]!, size: MAX_PART_BYTES + 1 }] })!, /size/);
  assert.equal(manifestProblem({ ...m, parts: [{ ...m.parts[0]!, size: MAX_PART_BYTES }] }), undefined);
  assert.match(manifestProblem({ ...m, version: "1.2" })!, /version/);
  assert.match(manifestProblem({ ...m, format: 2 })!, /format/);
  assert.throws(() => buildManifest("x", "0.7.0", files));
  assert.throws(() => signManifest(m, "AAAA"));
});

test("partMatches checks size and hash", () => {
  const m = buildManifest("0.7.1", "0.7.0", files);
  assert.equal(partMatches(m.parts[0]!, Buffer.from("core bytes")), true);
  assert.equal(partMatches(m.parts[0]!, Buffer.from("core byteX")), false);
  assert.equal(partMatches(m.parts[0]!, Buffer.from("core")), false);
  assert.ok(canonicalManifest(m).startsWith('{"format":1'));
});

test("planPartsUpdate: only changed parts, old shell, nothing newer", () => {
  const m = buildManifest("0.7.1", "0.7.0", files);
  const [core, ui] = m.parts;
  const plan = planPartsUpdate(m, { version: "0.7.0", shell: "0.7.0", hashes: { core: core!.sha256, ui: "old" } });
  assert.equal(plan.action, "parts");
  assert.deepEqual(plan.changed.map((p) => p.name), ["ui"]);
  assert.equal(planPartsUpdate(m, { version: "0.6.9", shell: "0.6.9", hashes: {} }).action, "installer");
  assert.equal(planPartsUpdate(m, { version: "0.7.1", shell: "0.7.1", hashes: {} }).action, "none");
  assert.equal(planPartsUpdate(m, { version: "0.7.0", shell: "0.7.0", hashes: { core: core!.sha256, ui: ui!.sha256 } }).action, "none");
});

test("vetManifest: a genuine but older manifest is a rollback; the same or a newer one is not", () => {
  const { priv, pub } = keys();
  const old = buildManifest("0.7.0", "0.7.0", files);
  const cur = buildManifest("0.7.1", "0.7.0", files);
  const next = buildManifest("0.7.2", "0.7.0", files);
  const installed = { version: "0.7.1", shell: "0.7.1", hashes: {} };
  const vet = (m: typeof old, floor?: string) => vetManifest(JSON.stringify(m), signManifest(m, priv), pub, installed, floor);
  // Older than the installed version: refused as a rollback, whatever its parts are.
  assert.deepEqual(vet(old), { ok: false, reason: "rollback", version: "0.7.0", floor: "0.7.1" });
  // The same version is not a rollback; there is just nothing new to plan.
  const same = vet(cur);
  assert.ok(same.ok && same.plan.action === "none");
  // A newer one is planned as before.
  const newer = vet(next);
  assert.ok(newer.ok && newer.plan.action === "parts");
  // A forged or badly signed manifest is "unverified", never a rollback verdict.
  assert.deepEqual(vetManifest(JSON.stringify(next), signManifest(next, keys().priv), pub, installed), { ok: false, reason: "unverified" });
});

test("vetManifest: the floor (highest ever accepted) also holds when the installed version went back", () => {
  const { priv, pub } = keys();
  const m = buildManifest("0.7.1", "0.7.0", files);
  // The installer was rolled back to 0.7.0, but 0.7.2 was accepted once: the signed 0.7.1 manifest is refused.
  const installed = { version: "0.7.0", shell: "0.7.0", hashes: {} };
  const v = vetManifest(JSON.stringify(m), signManifest(m, priv), pub, installed, "0.7.2");
  assert.deepEqual(v, { ok: false, reason: "rollback", version: "0.7.1", floor: "0.7.2" });
  // A lower or malformed floor changes nothing.
  assert.ok(vetManifest(JSON.stringify(m), signManifest(m, priv), pub, installed, "0.6.0").ok);
  assert.ok(vetManifest(JSON.stringify(m), signManifest(m, priv), pub, installed, "garbage").ok);
  assert.equal(raisedFloor(undefined, "0.7.1"), "0.7.1");
  assert.equal(raisedFloor("0.7.2", "0.7.1"), "0.7.2");
  assert.equal(raisedFloor("0.7.1", "0.7.2"), "0.7.2");
  assert.equal(raisedFloor("bad", "0.7.2"), "0.7.2");
});
