import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import tls from "node:tls";
import { pairingSecret, pinMatchesSecret, pinNonce, trimZeros } from "./pin.js";
import { decodeRecords, encodeAnnouncement } from "./mdns.js";
import { ANDROID_TV_TYPE, FCAST_TYPE, startMockTv, tvServices } from "./server.js";

test("PIN math: SHA-256 over moduli, exponents and nonce", () => {
  const c = { modulus: Buffer.from("00aabbcc", "hex"), exponent: Buffer.from("010001", "hex") };
  const s = { modulus: Buffer.from("00ddeeff", "hex"), exponent: Buffer.from("010001", "hex") };
  const expected = createHash("sha256")
    .update(Buffer.from("aabbcc", "hex"))
    .update(Buffer.from("010001", "hex"))
    .update(Buffer.from("ddeeff", "hex"))
    .update(Buffer.from("010001", "hex"))
    .update(Buffer.from("34ab", "hex"))
    .digest();
  const secret = pairingSecret(c, s, "ff34ab");
  assert.deepEqual(secret, expected);
  assert.equal(pinMatchesSecret(secret, expected.subarray(0, 1).toString("hex") + "34ab"), true);
  const wrong = ((expected[0]! + 1) & 255).toString(16).padStart(2, "0") + "34ab";
  assert.equal(pinMatchesSecret(secret, wrong), false);
});

test("PIN helpers", () => {
  assert.deepEqual(pinNonce("12abcd"), Buffer.from("abcd", "hex"));
  assert.throws(() => pinNonce("12"));
  assert.deepEqual(trimZeros(Buffer.from("0000ff", "hex")), Buffer.from("ff", "hex"));
});

test("mDNS announcement carries PTR, SRV, TXT and A records", () => {
  for (const s of tvServices("Mock TV", "10.0.0.5", 6467)) {
    const recs = decodeRecords(encodeAnnouncement(s));
    assert.deepEqual(recs.map((r) => r.type), [12, 33, 16, 1]);
    assert.equal(recs[0]!.name, `${s.type}.local`);
    assert.equal(recs[1]!.data.readUInt16BE(4), s.port);
    assert.deepEqual([...recs[3]!.data], [10, 0, 0, 5]);
  }
  const types = tvServices("x", "127.0.0.1", 1).map((s) => s.type);
  assert.deepEqual(types, [ANDROID_TV_TYPE, FCAST_TYPE]);
});

function selfSigned(): { key: string; cert: string } | undefined {
  try {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const key = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const args = ["req", "-x509", "-new", "-key", "/dev/stdin", "-subj", "/CN=mock-tv", "-days", "1"];
    const cert = execFileSync("openssl", args, { input: key, stdio: ["pipe", "pipe", "ignore"] }).toString();
    return { key, cert };
  } catch {
    return undefined;
  }
}

test("mock TV completes a mutual TLS handshake", async (t) => {
  const pair = selfSigned();
  if (!pair) return t.skip("openssl not available");
  const tv = await startMockTv({ ...pair, pairingPort: 0, noMdns: true });
  try {
    const peer = await new Promise<string>((resolve, reject) => {
      const sock = tls.connect({ host: "127.0.0.1", port: tv.pairingPort, key: pair.key, cert: pair.cert, rejectUnauthorized: false }, () => {
        const raw = sock.getPeerCertificate().raw;
        sock.end();
        resolve(new X509Certificate(raw).subject);
      });
      sock.on("error", reject);
    });
    assert.match(peer, /mock-tv/);
  } finally {
    await tv.close();
  }
});
