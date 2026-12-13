import { test } from "node:test";
import assert from "node:assert/strict";
import { choosePath, cleanTailscaleDirect, directUrls, hubUsable, isTailscaleIp } from "./direct-path.js";

const direct = { url: "https://pc.tail1234.ts.net", ip: "100.101.102.103" };

test("cleanTailscaleDirect keeps only tailnet addresses", () => {
  assert.deepEqual(cleanTailscaleDirect({ url: "https://pc.tail1234.ts.net/", ip: "100.64.0.1", dns: "PC.tail1234.ts.net." }), { url: "https://pc.tail1234.ts.net", ip: "100.64.0.1", dns: "pc.tail1234.ts.net" });
  for (const url of ["http://pc.tail1234.ts.net", "https://evil.example.com", "https://pc.ts.net.evil.com", "https://u:p@pc.tail1.ts.net", "https://pc.tail1.ts.net/x", "https://pc.tail1.ts.net?token=1", "https://pc.tail1.ts.net:8443"]) {
    assert.equal(cleanTailscaleDirect({ url }), undefined, url);
  }
  assert.equal(cleanTailscaleDirect({ ip: "192.168.1.5" }), undefined);
  assert.equal(cleanTailscaleDirect("x"), undefined);
  assert.equal(isTailscaleIp("100.128.0.1"), false);
  assert.equal(isTailscaleIp("100.127.255.254"), true);
});

test("directUrls: the HTTPS address first, then the 100.x address on the port", () => {
  assert.deepEqual(directUrls(direct, 7420), ["https://pc.tail1234.ts.net", "http://100.101.102.103:7420"]);
  assert.deepEqual(directUrls(undefined), []);
});

test("hubUsable: 2xx-4xx yes; no answer, 5xx and the storage limit no", () => {
  assert.equal(hubUsable({ status: 200 }), true);
  assert.equal(hubUsable({ status: 401 }), true);
  assert.equal(hubUsable({}), false);
  assert.equal(hubUsable({ status: 500 }), false);
  assert.equal(hubUsable({ status: 503, error: "hub-storage-limit" }), false);
  assert.equal(hubUsable({ status: 429, error: "hub-storage-limit" }), false);
});

test("choosePath: hub first, Tailscale when the hub is down and the address is known", () => {
  assert.deepEqual(choosePath({ status: 200 }, direct), { path: "hub", urls: [] });
  assert.deepEqual(choosePath({ status: 503, error: "hub-storage-limit" }, direct).path, "tailscale");
  assert.deepEqual(choosePath({}, direct).urls[0], "https://pc.tail1234.ts.net");
  assert.deepEqual(choosePath({}, undefined), { path: "none", urls: [] });
  assert.deepEqual(choosePath({ status: 502 }, undefined), { path: "hub", urls: [] });
});

test("a hub 503 switches the phone to the backup path, and back when the hub recovers", () => {
  // The phone's switch (index.html / path-core.ts): the hub answers 503 (its daily-storage refusal, a limit or any
  // server error), so it leaves the hub for the PC's Tailscale addresses — HTTPS first, the 100.x address second.
  for (const probe of [{ status: 503, error: "hub-storage-limit" }, { status: 503, error: "hub-limit" }, { status: 503 }, { status: 502 }]) {
    const sw = choosePath(probe, direct);
    assert.equal(sw.path, "tailscale", JSON.stringify(probe));
    assert.deepEqual(sw.urls, ["https://pc.tail1234.ts.net", "http://100.101.102.103:7420"]);
  }
  // The phone tries the backup addresses in order, like connectComputer: the first that answers health wins.
  const health = new Map([["https://pc.tail1234.ts.net", false], ["http://100.101.102.103:7420", true]]);
  const { urls } = choosePath({ status: 503, error: "hub-storage-limit" }, direct);
  let landed: string | undefined;
  for (const u of urls) if (health.get(u)) { landed = u; break; }
  assert.equal(landed, "http://100.101.102.103:7420");
  // Without a Tailscale address there is nothing to switch to: it stays on the hub (which shows its own error).
  assert.deepEqual(choosePath({ status: 503, error: "hub-storage-limit" }, undefined), { path: "hub", urls: [] });
  // The hub recovers: the phone goes back through it — the direct addresses are only a backup.
  assert.equal(choosePath({ status: 200 }, direct).path, "hub");
  assert.equal(choosePath({ status: 401 }, direct).path, "hub");
});
