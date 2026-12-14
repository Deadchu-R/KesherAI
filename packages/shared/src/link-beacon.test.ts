import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { beaconSecret, beaconTopic, openLink, sealLink } from "./link-beacon.js";

test("link beacon: the phone's key opens what the computer sealed; another key does not", async () => {
  const secret = await beaconSecret("kd_phone-key");
  const sealed = await sealLink(secret, { url: "https://a-b-c.trycloudflare.com", name: "PC", t: 5 });
  assert.deepEqual(await openLink(secret, sealed), { url: "https://a-b-c.trycloudflare.com", name: "PC", t: 5 });
  assert.equal(await openLink(await beaconSecret("kd_other"), sealed), undefined);
  assert.equal(await openLink(secret, `${sealed.slice(0, -4)}AAAA`), undefined);
  assert.match(await beaconTopic(secret), /^kai[0-9a-f]{40}$/);
  // Not an https address (a page could try to send the phone somewhere else): refused.
  assert.equal(await openLink(secret, await sealLink(secret, { url: "http://evil.example/x?y", t: 1 })), undefined);
  // Not a plain host (a page could try to send the phone to a specific path): refused.
  assert.equal(await openLink(secret, await sealLink(secret, { url: "https://example.com/path", t: 1 })), undefined);
});

test("link beacon: the phone app's copy (www/link-beacon.js) agrees with this one", async () => {
  const src = await readFile(new URL("../../../apps/android/www/link-beacon.js", import.meta.url), "utf8");
  const ctx: Record<string, unknown> = { crypto: globalThis.crypto, TextEncoder, TextDecoder, atob, fetch: async () => ({ ok: false }), AbortSignal };
  ctx.globalThis = ctx;
  runInNewContext(src, ctx);
  const phone = ctx.KesherBeacon as { secretOf: (k: string) => Promise<string>; topicOf: (s: string) => Promise<string>; open: (s: string, x: string) => Promise<unknown> };
  const secret = await beaconSecret("kd_phone-key");
  assert.equal(await phone.secretOf("kd_phone-key"), secret);
  assert.equal(await phone.topicOf(secret), await beaconTopic(secret));
  const opened = (await phone.open(secret, await sealLink(secret, { url: "https://pc.tail1.ts.net/", t: 9 }))) as { url: string; t: number };
  assert.equal(opened.url, "https://pc.tail1.ts.net");
  assert.equal(opened.t, 9);
});

test("link beacon: the phone asks the paired hub first and uses ntfy only when the hub has nothing", async () => {
  const src = await readFile(new URL("../../../apps/android/www/link-beacon.js", import.meta.url), "utf8");
  const secret = await beaconSecret("kd_phone-key");
  const topic = await beaconTopic(secret);
  const onHub = await sealLink(secret, { url: "https://hub-found.trycloudflare.com", t: 20 });
  const onNtfy = await sealLink(secret, { url: "https://ntfy-found.trycloudflare.com", t: 10 });
  const asked: string[] = [];
  let hubHas = true;
  const fetchFake = async (url: string) => {
    asked.push(url);
    if (url.startsWith("https://hub.example/")) return { ok: hubHas, json: async () => ({ sealed: onHub, at: 1 }) };
    return { ok: true, text: async () => JSON.stringify({ event: "message", message: onNtfy }) };
  };
  const ctx: Record<string, unknown> = { crypto: globalThis.crypto, TextEncoder, TextDecoder, atob, fetch: fetchFake, AbortSignal, URL };
  ctx.globalThis = ctx;
  runInNewContext(src, ctx);
  const phone = ctx.KesherBeacon as { find: (keys: string[], hub?: string) => Promise<{ url: string } | undefined> };
  assert.equal((await phone.find(["kd_phone-key"], "https://hub.example/app?x=1"))?.url, "https://hub-found.trycloudflare.com");
  assert.deepEqual(asked, [`https://hub.example/api/beacon/${topic}`]);
  asked.length = 0;
  hubHas = false;
  assert.equal((await phone.find(["kd_phone-key"], "https://hub.example"))?.url, "https://ntfy-found.trycloudflare.com");
  assert.equal(asked.length, 2);
  asked.length = 0;
  // No hub (or not https): straight to ntfy.
  assert.equal((await phone.find(["kd_phone-key"], "http://hub.example"))?.url, "https://ntfy-found.trycloudflare.com");
  assert.equal((await phone.find(["kd_phone-key"]))?.url, "https://ntfy-found.trycloudflare.com");
  assert.ok(asked.every((u) => u.startsWith("https://ntfy.sh/")));
});
