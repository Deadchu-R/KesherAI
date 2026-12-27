import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { importPrivateJwk, keyFingerprint, openEnvelope } from "./hub-crypto.js";
import { BODY_FOR_KIND, parseEnvelope, ttlFor, type SealedKind } from "./hub-protocol.js";

// The same vectors as kesherd's tests (apps/kesherd/crates/kesher-core/src/hub.rs): the last one was sealed there.
const vectors = JSON.parse(readFileSync(new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/hub-vectors.json", import.meta.url), "utf8")) as {
  a: object;
  b: object;
  fingerprint: string;
  cases: { body: string; envelope: unknown }[];
};

test("hub envelopes are the same in kesherd and here", async () => {
  const a = await importPrivateJwk(JSON.stringify(vectors.a));
  const b = await importPrivateJwk(JSON.stringify(vectors.b));
  assert.equal(await keyFingerprint(a.publicKey), vectors.fingerprint);
  for (const c of vectors.cases) {
    const env = parseEnvelope(c.envelope);
    assert.ok(env);
    assert.deepEqual(await openEnvelope(env, b.privateKey, a.publicKey), JSON.parse(c.body));
  }
});

// The same cases as kesherd's test in hub.rs: a kind, a limit or an envelope check changed on one side fails there.
const checks = JSON.parse(readFileSync(new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/hub-envelope-cases.json", import.meta.url), "utf8")) as {
  base: Record<string, unknown>;
  kinds: { kind: SealedKind; body: string; maxTtl: number }[];
  cases: { name: string; set: Record<string, unknown>; ctLength?: number; ttl: number | null }[];
};

test("hub envelope kinds and checks are the same in kesherd and here", () => {
  assert.deepEqual(checks.kinds.map((k) => k.kind).sort(), Object.keys(BODY_FOR_KIND).sort());
  for (const k of checks.kinds) {
    assert.equal(BODY_FOR_KIND[k.kind], k.body, k.kind);
    assert.equal(ttlFor(k.kind, 1e9), k.maxTtl, k.kind);
  }
  for (const c of checks.cases) {
    const envelope = { ...checks.base, ...c.set, ...(c.ctLength ? { ct: "A".repeat(c.ctLength) } : {}) };
    assert.equal(parseEnvelope(envelope)?.ttl ?? null, c.ttl, c.name);
  }
});
