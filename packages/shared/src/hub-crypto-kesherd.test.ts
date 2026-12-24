import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { importPrivateJwk, keyFingerprint, openEnvelope } from "./hub-crypto.js";
import { parseEnvelope } from "./hub-protocol.js";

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
