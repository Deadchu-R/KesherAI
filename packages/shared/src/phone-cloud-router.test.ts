import { test } from "node:test";
import assert from "node:assert/strict";
import { hasSensitiveWord, openVault, phoneCloudReasonLabel, routePhoneCloud, sealVault } from "./phone-cloud-router.js";

const base = { text: "what is the capital of France", need: "chat" as const, pcOn: false, synced: new Set(["fc-openrouter", "nvidia-nim"]) };

test("PC off: the phone answers through a synced free cloud provider", () => {
  const r = routePhoneCloud(base);
  assert.ok(r.to === "nvidia-nim" || r.to === "fc-openrouter");
  assert.equal(r.providers.find((p) => p.id === "fc-zhipu")?.reason, "no key synced to this phone");
  assert.match(r.providers.find((p) => p.id === "codex")!.reason, /needs a machine/);
});

test("PC on: the PC path comes first", () => {
  assert.equal(routePhoneCloud({ ...base, pcOn: true }).to, "pc");
});

test("nothing synced and PC off: none, with reasons", () => {
  const r = routePhoneCloud({ ...base, synced: new Set() });
  assert.equal(r.to, "none");
  assert.ok(r.providers.every((p) => !p.ok));
});

test("sensitive words: GhostCLI refuses (also in Hebrew); Gemini only for research; quota out is skipped", () => {
  assert.ok(hasSensitiveWord("my password is"));
  assert.ok(hasSensitiveWord("הסיסמה שלי"));
  const r = routePhoneCloud({ ...base, pcOn: true, text: "send the password", need: "research" });
  assert.equal(r.providers.find((p) => p.id === "ghostcli")?.ok, false);
  assert.equal(r.providers.find((p) => p.id === "gemini")?.ok, true);
  assert.equal(routePhoneCloud({ ...base, pcOn: true }).providers.find((p) => p.id === "gemini")?.ok, false);
  assert.equal(routePhoneCloud({ ...base, quotaOut: new Set(["nvidia-nim"]) }).to, "fc-openrouter");
  assert.equal(phoneCloudReasonLabel("quota is out", "he"), "המכסה נגמרה");
});

test("vault: sealed blob hides the key, opens only with the right key", async () => {
  const key = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const blob = await sealVault({ "nvidia-nim": "nvapi-SECRET123", codex: "x" }, key);
  assert.ok(!JSON.stringify(blob).includes("SECRET123"));
  assert.deepEqual(await openVault(blob, key), { "nvidia-nim": "nvapi-SECRET123" });
  assert.equal(await openVault(blob, globalThis.crypto.getRandomValues(new Uint8Array(32))), null);
});
