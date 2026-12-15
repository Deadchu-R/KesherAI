import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseLink, connectLanFirst, isPrivateIpv4, LINK_TIMEOUT_MS, linkRoute, orderLinks } from "./lan-first.js";

const LAN = "http://192.168.1.20:7420";
const LAN2 = "http://10.0.0.5:7420";
const TS = "https://pc.tail1234.ts.net";
const TS_IP = "http://100.101.102.103:7420";
const CF = "https://quiet-river-1234.trycloudflare.com";

test("isPrivateIpv4 knows the home ranges", () => {
  for (const ip of ["10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.10", "169.254.1.1"]) assert.equal(isPrivateIpv4(ip), true, ip);
  for (const ip of ["172.32.0.1", "8.8.8.8", "100.101.102.103", "192.169.1.1", "300.1.1.1", "pc.local"]) assert.equal(isPrivateIpv4(ip), false, ip);
});

test("linkRoute sorts addresses into home network, Tailscale and relay", () => {
  assert.equal(linkRoute(LAN), "lan");
  assert.equal(linkRoute("http://desktop.local:7420"), "lan");
  assert.equal(linkRoute(TS), "tailscale");
  assert.equal(linkRoute(TS_IP), "tailscale");
  assert.equal(linkRoute(CF), "relay");
  assert.equal(linkRoute("not a url"), "relay");
});

test("orderLinks puts the home network first even when the tunnel worked last, then the relay, then Tailscale", () => {
  assert.deepEqual(orderLinks([CF, TS, LAN, TS_IP, LAN2], CF), [LAN, LAN2, CF, TS, TS_IP]);
  // Tailscale before the relay only when the user chose it.
  assert.deepEqual(orderLinks([CF, TS, LAN, TS_IP, LAN2], CF, { preferTailscale: true }), [LAN, LAN2, TS, TS_IP, CF]);
  // Inside a group the last one that worked comes first; duplicates go.
  assert.deepEqual(orderLinks([LAN, LAN2, LAN, CF], LAN2), [LAN2, LAN, CF]);
});

test("chooseLink: LAN when it answers, else falls back to the relay and says so", () => {
  const links = [CF, LAN];
  assert.deepEqual(chooseLink(links, [{ link: LAN, ok: true }, { link: CF, ok: true }]), { link: LAN, route: "lan", fellBack: false });
  assert.deepEqual(chooseLink(links, [{ link: LAN, ok: false }, { link: CF, ok: true }]), { link: CF, route: "relay", fellBack: true });
  // No home address at all: the relay is not a fallback, it is the only way.
  assert.deepEqual(chooseLink([CF], [{ link: CF, ok: true }]), { link: CF, route: "relay", fellBack: false });
  assert.equal(chooseLink(links, [{ link: LAN, ok: false }, { link: CF, ok: false }]), undefined);
});

test("away from home without Tailscale's VPN the relay is used (r-20261215-22), and Tailscale is never tried", async () => {
  // The phone's saved addresses as after Tailscale was added: home, the PC's ts.net and 100.x, the Cloudflare tunnel.
  // Away from home with the VPN off only the relay answers.
  const tried: Array<[string, number]> = [];
  const away = await connectLanFirst([TS, TS_IP, CF, LAN], async (l, ms) => (tried.push([l, ms]), l === CF), TS);
  assert.deepEqual(tried, [[LAN, LAN_MS()], [CF, LINK_TIMEOUT_MS.relay]]);
  assert.deepEqual(away, { link: CF, route: "relay", fellBack: true });
  // Even with no home address saved, the relay comes before Tailscale.
  assert.deepEqual(orderLinks([TS, CF], TS)[0], CF);
  // With Tailscale chosen first and the VPN off it still falls back to the relay.
  tried.length = 0;
  const chosen = await connectLanFirst([TS, CF, LAN], async (l, ms) => (tried.push([l, ms]), l === CF), TS, () => false, { preferTailscale: true });
  assert.deepEqual(tried, [[LAN, LAN_MS()], [TS, LINK_TIMEOUT_MS.tailscale], [CF, LINK_TIMEOUT_MS.relay]]);
  assert.equal(chosen?.route, "relay");
});

test("connectLanFirst tries the LAN with a short timeout, then Cloudflare, then Tailscale, and stops at the first answer", async () => {
  const tried: Array<[string, number]> = [];
  const viaTs = await connectLanFirst([CF, TS, LAN], async (l, ms) => (tried.push([l, ms]), l === TS), CF);
  assert.deepEqual(tried, [[LAN, LAN_MS()], [CF, LINK_TIMEOUT_MS.relay], [TS, LINK_TIMEOUT_MS.tailscale]]);
  assert.deepEqual(viaTs, { link: TS, route: "tailscale", fellBack: true });

  tried.length = 0;
  const home = await connectLanFirst([CF, TS, LAN], async (l, ms) => (tried.push([l, ms]), true), CF);
  assert.deepEqual(tried, [[LAN, LAN_MS()]]);
  assert.equal(home?.route, "lan");

  // A probe that throws counts as no answer; Cancel stops before the next address.
  assert.equal((await connectLanFirst([LAN, CF], async (l) => { if (l === LAN) throw new Error("net"); return true; }))?.link, CF);
  let n = 0;
  assert.equal(await connectLanFirst([LAN, CF], async () => (n++, false), undefined, () => n >= 1), undefined);
  assert.equal(n, 1);
});

function LAN_MS(): number {
  assert.ok(LINK_TIMEOUT_MS.lan < LINK_TIMEOUT_MS.relay);
  return LINK_TIMEOUT_MS.lan;
}
