import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { pairedServers, parsePeerKey, rememberPairedServer, remoteAllowed, sasFromDigest, sasInput, toBase64Url } from "./server-pairing.js";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const key = (fill: number) => toBase64Url(new Uint8Array(32).fill(fill));

test("peer key: 32-byte base64url round-trips; other lengths and characters are refused", () => {
  const bytes = Uint8Array.from({ length: 32 }, (_, i) => i * 7);
  assert.deepEqual(parsePeerKey(toBase64Url(bytes)), bytes);
  assert.equal(parsePeerKey(toBase64Url(new Uint8Array(31))), null);
  assert.equal(parsePeerKey("A".repeat(42) + "B"), null);
  assert.equal(parsePeerKey("+".repeat(43)), null);
  assert.equal(parsePeerKey(42), null);
});

test("SAS: both sides get the same 6 digits whatever the order of keys", () => {
  const a = parsePeerKey(key(1))!;
  const b = parsePeerKey(key(2))!;
  const sas = (x: Uint8Array, y: Uint8Array) => sasFromDigest(createHash("sha256").update(sasInput(x, y)).digest());
  assert.equal(sas(a, b), sas(b, a));
  assert.match(sas(a, b), /^\d{3} \d{3}$/);
});

test("approving writes key and scope at once; chat-only refuses agent requests; unknown servers are refused", () => {
  const s = memory();
  assert.equal(remoteAllowed(s, "https://pc.example/", "chat"), false);
  assert.equal(rememberPairedServer(s, { server: "https://pc.example/", peerKey: key(3), scope: "chat", at: 1 }), true);
  assert.equal(remoteAllowed(s, "https://pc.example/", "chat"), true);
  assert.equal(remoteAllowed(s, "https://pc.example/", "agents"), false);
  rememberPairedServer(s, { server: "https://pc.example/", peerKey: key(3), scope: "agents", at: 2 });
  assert.equal(pairedServers(s).length, 1);
  assert.equal(remoteAllowed(s, "https://pc.example/", "agents"), true);
  assert.equal(rememberPairedServer(s, { server: "https://x/", peerKey: "bad", scope: "chat", at: 3 }), false);
});
