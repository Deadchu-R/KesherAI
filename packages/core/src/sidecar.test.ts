import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSidecarReady, sidecarBinary, sidecarPairLink } from "./sidecar.js";

const READY = JSON.stringify({
  v: 1,
  event: "ready",
  admin: "127.0.0.1:39217",
  adminToken: "abc123",
  url: "http://100.64.1.2:8443",
});

test("the sidecar's ready line gives the loopback admin and the tunnel address", () => {
  assert.deepEqual(parseSidecarReady(READY), {
    admin: "127.0.0.1:39217",
    adminToken: "abc123",
    url: "http://100.64.1.2:8443",
  });
});

test("anything else on stdout is not the ready line", () => {
  assert.equal(parseSidecarReady("tsnet: using profile"), null);
  assert.equal(parseSidecarReady(""), null);
  assert.equal(parseSidecarReady(JSON.stringify({ v: 1, event: "boot" })), null);
  // The admin API carries the codes' keys: a sidecar that put it on the network is not accepted.
  assert.equal(
    parseSidecarReady(JSON.stringify({ v: 1, event: "ready", admin: "0.0.0.0:8443", adminToken: "t", url: "http://100.64.1.2:8443" })),
    null,
  );
  assert.equal(parseSidecarReady(JSON.stringify({ v: 1, event: "ready", admin: "127.0.0.1:1", url: "http://100.64.1.2:8443" })), null);
});

test("the QR link is the shape the phone app already opens", () => {
  const link = sidecarPairLink("http://100.64.1.2:8443/", "one-time-code");
  assert.ok(link.startsWith("kesherai://connect?server="));
  const server = decodeURIComponent(link.slice("kesherai://connect?server=".length));
  assert.equal(server, "http://100.64.1.2:8443/?token=one-time-code");
  // The code travels inside the link, never beside it, so a scanner that only reads the address still pairs.
  assert.ok(server.includes("token=one-time-code"));
});

test("KESHER_SIDECAR points at a sidecar kept somewhere else", () => {
  assert.equal(sidecarBinary({ KESHER_SIDECAR: "/opt/kesher/sidecar" }), "/opt/kesher/sidecar");
});
