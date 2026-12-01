import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { GoogleGate, GoogleKeys, emailHash, verifyIdToken, type Jwk } from "./remote-google.js";
import { RemoteDesktop, deviceHash, hashPin } from "./remote-desktop.js";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: "jwk" }) as { n: string; e: string; kty: string }), kid: "k1", alg: "RS256" } as Jwk;
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const NOW = 1_800_000_000_000;

/** A Google-style ID token signed with a key. */
function token(claims: Record<string, unknown>, key = privateKey, head: Record<string, unknown> = { alg: "RS256", kid: "k1" }): string {
  const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const body = `${b(head)}.${b({ iss: "https://accounts.google.com", aud: "client-1", sub: "sub-1", email: "me@example.com", email_verified: true, iat: NOW / 1000 - 10, exp: NOW / 1000 + 3000, nonce: "n1", ...claims })}`;
  return `${body}.${sign("RSA-SHA256", Buffer.from(body), key).toString("base64url")}`;
}
const ok = { clientIds: ["client-1"], keys: [jwk], now: NOW, nonce: "n1" };

test("ID token: a good one is accepted; a wrong signature, issuer, audience, expiry, nonce or algorithm is refused", () => {
  assert.deepEqual(verifyIdToken(token({}), ok), { sub: "sub-1", email: "me@example.com", emailVerified: true });
  assert.throws(() => verifyIdToken(token({}, other.privateKey), ok), /signature/);
  assert.throws(() => verifyIdToken(token({ iss: "https://evil.example" }), ok), /not from Google/);
  assert.throws(() => verifyIdToken(token({ aud: "someone-else" }), ok), /another app/);
  assert.throws(() => verifyIdToken(token({ exp: NOW / 1000 - 1 }), ok), /expired/);
  assert.throws(() => verifyIdToken(token({ nonce: "other" }), ok), /this sign-in/);
  assert.throws(() => verifyIdToken(token({}, privateKey, { alg: "none", kid: "k1" }), ok), /Not a Google token/);
  assert.throws(() => verifyIdToken(token({}, privateKey, { alg: "RS256", kid: "zz" }), ok), /Unknown Google key/);
  assert.throws(() => verifyIdToken("a.b", ok), /Not a Google token/);
  assert.equal(verifyIdToken(token({ iss: "accounts.google.com" }), ok).sub, "sub-1");
});

test("Google's keys are fetched once and kept; a forced read fetches again; a bad answer is an error", async () => {
  let calls = 0;
  let t = 0;
  const fetcher = (async () => (calls++, new Response(JSON.stringify({ keys: [jwk, { nope: 1 }] })))) as typeof fetch;
  const k = new GoogleKeys(fetcher, () => t);
  assert.equal((await k.get()).length, 1);
  await k.get();
  assert.equal(calls, 1);
  t += 3_700_000;
  await k.get();
  await k.get(true);
  assert.equal(calls, 3);
  await assert.rejects(() => new GoogleKeys((async () => new Response("{}", { status: 500 })) as typeof fetch).get(), /keys/);
});

test("only the id and an email hash are kept of the account", () => {
  const h = emailHash(" Me@Example.com ");
  assert.equal(h, emailHash("me@example.com"));
  assert.doesNotMatch(h, /example/);
});

test("the gate: nonces and tickets are single-use, bound to the account and the phone, and expire", () => {
  let t = 0;
  const g = new GoogleGate(() => t);
  const n = g.nonce();
  assert.equal(g.takeNonce(n), true);
  assert.equal(g.takeNonce(n), false, "a nonce works once");
  const ticket = g.issue("sub-1", "dev-a");
  assert.equal(g.valid(ticket, "sub-1", "dev-a"), true);
  assert.equal(g.valid(ticket, "sub-2", "dev-a"), false, "another account");
  assert.equal(g.valid(ticket, "sub-1", "dev-b"), false, "another phone");
  g.spend(ticket);
  assert.equal(g.valid(ticket, "sub-1", "dev-a"), false);
  const late = g.issue("sub-1", "dev-a");
  t += 11 * 60_000;
  assert.equal(g.valid(late, "sub-1", "dev-a"), false, "expired");
});

const PIN = "246810";
const DEV = "phone-device-id-0001";
function rig(google = true) {
  const settings = { enabled: true, pinHash: hashPin(PIN), ...(google ? { google: { sub: "sub-1", emailHash: "h", linkedAt: "x" } } : {}) };
  const rd = new RemoteDesktop(() => settings);
  return { rd, settings };
}

test("with a linked account a session needs its ticket AND the PIN; the ticket is bound to the phone and spent by the session", () => {
  const { rd } = rig();
  assert.throws(() => rd.start(PIN, "p"), /Sign in with the Google account/);
  const ticket = rd.gate.issue("sub-1", deviceHash(DEV));
  assert.throws(() => rd.start(PIN, "p", ticket, "another-device-id-0002"), /Sign in with the Google account/);
  assert.throws(() => rd.start("000000", "p", ticket, DEV), /Wrong PIN/);
  const token = rd.start(PIN, "p", ticket, DEV);
  assert.ok(token);
  assert.equal(rd.status().google, true);
  assert.throws(() => rd.start(PIN, "p", ticket, DEV), /Sign in with the Google account/, "a ticket works once");
});

test("the approval-on-the-computer way is only a fallback while no account is linked", () => {
  assert.throws(() => rig().rd.request("p", DEV), /Google account and the PIN/);
  const none = rig(false);
  assert.ok(none.rd.request("p", DEV).code);
  assert.ok(none.rd.start(PIN, "p"), "no account: the PIN alone, as before");
});

test("unlinking or changing the account ends a running session", () => {
  const { rd, settings } = rig();
  const token = rd.start(PIN, "p", rd.gate.issue("sub-1", deviceHash(DEV)), DEV);
  assert.equal(rd.status().active, true);
  (settings as { google?: unknown }).google = undefined;
  assert.equal(rd.status().active, false);
  assert.throws(() => rd.displays(token), /ended/);
});

test("PIN lockout: five wrong in a row lock it, and each new lock lasts twice as long", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { rd } = rig(false);
  const fail = () => {
    for (let i = 0; i < 5; i++) assert.throws(() => rd.start("000000", "p"), /Wrong PIN/);
  };
  fail();
  assert.throws(() => rd.start(PIN, "p"), /Too many/, "even the right PIN waits");
  t.mock.timers.tick(10 * 60_000 + 1);
  fail();
  t.mock.timers.tick(10 * 60_000 + 1);
  assert.throws(() => rd.start(PIN, "p"), /Too many/, "the second lock is 20 minutes");
  t.mock.timers.tick(10 * 60_000);
  assert.ok(rd.start(PIN, "p"), "after it the right PIN works and resets the backoff");
});
