import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataPaths, loadConfig, saveConfig, sealText, unsealText, useSecretBox, withSecrets, type SecretBox } from "./config.js";

/** A stand-in for the system's protection: reversible, and not the plain text. */
const box: SecretBox = { seal: (t) => Buffer.from(`x${t}`).toString("base64"), unseal: (t) => Buffer.from(t, "base64").toString().slice(1) };

test("keys at rest: written encrypted, read back, and a plain config still loads", async () => {
  const paths = dataPaths(await mkdtemp(join(tmpdir(), "kesher-sec-")));
  // An older, plain config.
  await writeFile(paths.config, JSON.stringify({ providers: [{ id: "openai", type: "openai", apiKey: "sk-plain" }], telegram: { token: "tg-1" } }));
  useSecretBox(box);
  try {
    const c = await loadConfig(paths);
    assert.equal(c.providers.find((p) => p.id === "openai")?.apiKey, "sk-plain");
    await saveConfig(paths, c);
    const raw = await readFile(paths.config, "utf8");
    assert.ok(!raw.includes("sk-plain") && !raw.includes("tg-1"), "no secret in plain text on disk");
    assert.match(raw, /enc:v1:/);
    const again = await loadConfig(paths);
    assert.equal(again.providers.find((p) => p.id === "openai")?.apiKey, "sk-plain");
    assert.equal(again.telegram.token, "tg-1");
  } finally {
    useSecretBox(undefined);
  }
});

test("a secret this run cannot read is kept as it was, not lost", () => {
  const sealed = withSecrets({ providers: [{ id: "g", apiKey: "k1" }], github: { token: "gh" } }, "seal", box);
  const read = withSecrets(sealed, "unseal", undefined);
  assert.equal((read.providers as Array<{ apiKey?: string }>)[0]?.apiKey, undefined);
  const written = withSecrets(read, "seal", undefined);
  assert.deepEqual(written, sealed);
  // A new key typed in this run wins over the kept one.
  (read.providers as Array<{ apiKey?: string }>)[0]!.apiKey = "k2";
  const replaced = withSecrets(read, "seal", undefined);
  assert.equal((replaced.providers as Array<{ apiKey?: string }>)[0]?.apiKey, "k2");
});

test("the cloud hub's device token and private key are secrets too", () => {
  const sealed = withSecrets({ hub: { enabled: true, url: "https://hub.example.test", token: "kh_tok", key: '{"d":"x"}' } }, "seal", box);
  const raw = JSON.stringify(sealed);
  assert.ok(!raw.includes("kh_tok") && !raw.includes('\\"d\\"'), "neither is written in plain text");
  assert.ok(raw.includes("https://hub.example.test"), "the address is not a secret");
  const back = withSecrets(sealed, "unseal", box).hub as { token?: string; key?: string };
  assert.equal(back.token, "kh_tok");
  assert.equal(back.key, '{"d":"x"}');
});

test("the backup relays' keys are secrets (the Supabase URL is not)", () => {
  const sealed = withSecrets({ hub: { relays: { ablyKey: "a.b:ablysecret", supabaseUrl: "https://abcdefghijkl.supabase.co", supabaseKey: "sbsecret" } } }, "seal", box);
  const text = JSON.stringify(sealed);
  assert.ok(!text.includes("ablysecret") && !text.includes("sbsecret"));
  assert.ok(text.includes("https://abcdefghijkl.supabase.co"));
  assert.deepEqual((withSecrets(sealed, "unseal", box).hub as { relays: unknown }).relays, { ablyKey: "a.b:ablysecret", supabaseUrl: "https://abcdefghijkl.supabase.co", supabaseKey: "sbsecret" });
});

test("the travel search keys (Amadeus key and secret, Duffel and Travelpayouts tokens) are secrets; the host and airport are not", () => {
  const sealed = withSecrets({ travel: { amadeusKey: "amk-1", amadeusSecret: "ams-2", duffelToken: "duffel_test_3", travelpayoutsToken: "tp-token-4", amadeusHost: "test", origin: "TLV" } }, "seal", box);
  const raw = JSON.stringify(sealed);
  assert.ok(!raw.includes("amk-1") && !raw.includes("ams-2") && !raw.includes("duffel_test_3") && !raw.includes("tp-token-4"), "none in plain text");
  assert.ok(raw.includes('"TLV"') && raw.includes('"test"'));
  assert.deepEqual(withSecrets(sealed, "unseal", box).travel, { amadeusKey: "amk-1", amadeusSecret: "ams-2", duffelToken: "duffel_test_3", travelpayoutsToken: "tp-token-4", amadeusHost: "test", origin: "TLV" });
});

test("fails closed: a box that refuses keeps every secret off disk (Linux without a keyring)", () => {
  const refusing: SecretBox = { refuses: "no keyring", seal: () => { throw new Error("no keyring"); }, unseal: () => { throw new Error("no keyring"); } };
  const sealed = withSecrets({ providers: [{ id: "openai", type: "openai", apiKey: "sk-plain" }] }, "seal", refusing);
  assert.ok(!JSON.stringify(sealed).includes("sk-plain"));
  useSecretBox(refusing);
  try {
    const t = sealText("refresh-token");
    assert.ok(!t.includes("refresh-token"));
    assert.equal(unsealText(t), undefined, "reads back as not openable");
  } finally {
    useSecretBox(undefined);
  }
});
