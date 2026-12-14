import { test } from "node:test";
import assert from "node:assert/strict";
import { beaconSecret, beaconTopic, openLink } from "@kesher/shared";
import { beaconPost, LinkBeaconPoster } from "./link-beacon-post.js";

test("the address goes to each phone's topic, sealed for its key; again only when it changes or hours pass", async () => {
  const secret = await beaconSecret("kd_phone");
  const sent: Array<{ topic: string; body: string }> = [];
  let url: string | undefined = "https://one.trycloudflare.com";
  const p = new LinkBeaconPoster(() => url, async () => [secret, secret], () => "PC", async (topic, body) => void sent.push({ topic, body }), 3600_000);
  assert.equal(await p.check(1000), 1);
  assert.equal(sent[0]!.topic, await beaconTopic(secret));
  assert.equal((await openLink(secret, sent[0]!.body))?.url, "https://one.trycloudflare.com");
  assert.equal(await p.check(2000), 0);
  url = "https://two.trycloudflare.com";
  assert.equal(await p.check(3000), 1);
  assert.equal(await p.check(3000 + 3600_000), 1);
  url = undefined;
  assert.equal(await p.check(9e9), 0);
});

test("the paired hub gets the address first; ntfy only without a hub or when the hub refuses", async () => {
  const ntfy: string[] = [];
  const hubbed: string[] = [];
  const fallback = async (topic: string) => void ntfy.push(topic);
  let hub: { postBeacon(topic: string, sealed: string): Promise<boolean> } | undefined = { postBeacon: async (topic) => (hubbed.push(topic), true) };
  const post = beaconPost(() => hub, fallback);
  await post("kaiA", "sealed");
  assert.deepEqual([hubbed, ntfy], [["kaiA"], []]);
  hub = { postBeacon: async () => false };
  await post("kaiB", "sealed");
  hub = { postBeacon: async () => { throw new Error("down"); } };
  await post("kaiC", "sealed");
  hub = undefined;
  await post("kaiD", "sealed");
  assert.deepEqual(ntfy, ["kaiB", "kaiC", "kaiD"]);
});
