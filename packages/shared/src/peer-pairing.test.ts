import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PairingSession,
  TrustedPeers,
  createPairingQr,
  exportIdentity,
  generateIdentity,
  importIdentity,
  openMessage,
  parsePairingQr,
  sealMessage,
  signChallenge,
} from "./peer-pairing.js";

function pair() {
  const a = generateIdentity();
  const b = generateIdentity();
  const { qr } = createPairingQr(a.endpointId);
  const parsed = parsePairingQr(qr)!;
  const sa = new PairingSession(a, parsed.secret, "shower");
  const sb = new PairingSession(b, parsed.secret, "scanner");
  return { a, b, sa, sb, parsed };
}

test("two peers pair via QR and exchange EndpointIds", () => {
  const { a, b, sa, sb, parsed } = pair();
  assert.ok(sb.receiveHello(sa.hello(), parsed.endpointId));
  assert.ok(sa.receiveHello(sb.hello()));
  assert.ok(sa.verifyProof(sb.proof()!));
  assert.ok(sb.verifyProof(sa.proof()!));
  assert.equal(sa.peerEndpointId, b.endpointId);
  assert.equal(sb.peerEndpointId, a.endpointId);
  assert.deepEqual(sa.sessionKey, sb.sessionKey);
  const sealed = sealMessage(sa.sessionKey!, Buffer.from("hi"));
  assert.equal(openMessage(sb.sessionKey!, sealed)?.toString(), "hi");
  sealed[sealed.length - 1] ^= 1;
  assert.equal(openMessage(sb.sessionKey!, sealed), null);
});

test("a peer without the QR secret is rejected", () => {
  const { a, sa } = pair();
  const evil = new PairingSession(generateIdentity(), createPairingQr(a.endpointId).secret, "scanner");
  assert.equal(sa.receiveHello(evil.hello()), false);
  assert.equal(sa.proof(), null);
});

test("scanner rejects a different EndpointId than the QR", () => {
  const { sa, sb } = pair();
  assert.equal(sb.receiveHello(sa.hello(), generateIdentity().endpointId), false);
});

test("bad QR text is refused", () => {
  assert.equal(parsePairingQr("hello"), null);
  assert.equal(parsePairingQr("kesher-pair:v1:AAAA:BBBB"), null);
});

test("trusted group rejects unauthenticated connections", () => {
  const a = generateIdentity();
  const b = generateIdentity();
  const stranger = generateIdentity();
  const group = new TrustedPeers();
  group.add(b.endpointId, Buffer.alloc(32));
  const ch = group.challenge();
  assert.ok(group.accept(b.endpointId, ch, signChallenge(b, ch)));
  assert.equal(group.accept(stranger.endpointId, ch, signChallenge(stranger, ch)), false);
  assert.equal(group.accept(b.endpointId, ch, signChallenge(a, ch)), false);
  assert.equal(group.accept(b.endpointId, ch, "x"), false);
});

test("identity round-trips", () => {
  const a = generateIdentity();
  assert.equal(importIdentity(exportIdentity(a)).endpointId, a.endpointId);
});
