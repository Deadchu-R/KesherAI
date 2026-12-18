import { test } from "node:test";
import assert from "node:assert/strict";
import { ScreenApprovals, appAccess, frameHash, pixelate, prepareCloudEgress, sensitiveRects, type Frame, type ScreenWord } from "./screen-gate.js";

// Built from parts, so no scanner mistakes this test file for real secrets.
const gh = "ghp" + "_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
const grants = { "chrome.exe": "granted", "bank.exe": "restricted" } as const;

/** A frame with a different colour in every pixel, so pixelation is visible. */
function frame(width = 200, height = 40): Frame {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i++) data[i] = (i * 37) % 256;
  return { width, height, data };
}

const row = (texts: string[]): ScreenWord[] => texts.map((text, i) => ({ text, x: i * 40, y: 10, w: 36, h: 14 }));

test("apps: granted, restricted and unlisted (blocked)", () => {
  assert.deepEqual(appAccess("Chrome.exe", grants), { access: "granted", capture: true, cloud: true, act: true });
  assert.deepEqual(appAccess("bank.exe", grants), { access: "restricted", capture: true, cloud: false, act: false });
  assert.deepEqual(appAccess("other.exe", grants), { access: "blocked", capture: false, cloud: false, act: false });
  assert.equal(appAccess("", grants).access, "blocked");
});

test("card numbers split into groups and keys are found on screen; plain words are not", () => {
  const words = row(["card", "4111", "1111", "1111", "1111"]);
  assert.equal(sensitiveRects(words).length, 4);
  assert.equal(sensitiveRects(row(["token", gh])).length, 1);
  assert.equal(sensitiveRects(row(["hello", "world"])).length, 0);
});

test("pixelate hides the box and leaves the rest", () => {
  const f = frame();
  const before = new Uint8ClampedArray(f.data);
  pixelate(f, [{ x: 0, y: 0, w: 12, h: 12 }]);
  const px = (x: number, y: number): number[] => Array.from(f.data.slice((y * f.width + x) * 4, (y * f.width + x) * 4 + 4));
  assert.deepEqual(px(0, 0), px(11, 11), "one block, one colour");
  assert.deepEqual(Array.from(f.data.slice((20 * f.width + 100) * 4, (20 * f.width + 100) * 4 + 4)), Array.from(before.slice((20 * f.width + 100) * 4, (20 * f.width + 100) * 4 + 4)));
});

test("cloud egress: secrets and cards are blurred and redacted; other apps are refused", () => {
  const f = frame();
  const words = row(["card", "4111", "1111", "1111", "1111"]);
  const r = prepareCloudEgress({ app: "chrome.exe", frame: f, words, grants });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.blurred, 4);
  assert.ok(!r.text.includes("4111"));
  assert.notEqual(frameHash(r.frame), frameHash(f), "the copy is pixelated");
  assert.deepEqual(prepareCloudEgress({ app: "bank.exe", frame: f, words, grants }), { ok: false, reason: "restricted-app" });
  assert.deepEqual(prepareCloudEgress({ app: "other.exe", frame: f, words, grants }), { ok: false, reason: "blocked-app" });
});

test("actions need a matching, unexpired, unused digest", () => {
  let now = 1_000;
  const ap = new ScreenApprovals(() => now, 5_000);
  const fd = frameHash(frame());
  const action = { kind: "click", args: { x: 10, y: 20 } };
  const base = { app: "chrome.exe", action, frameDigest: fd, grants };

  assert.deepEqual(ap.authorize(base), { ok: false, reason: "missing-digest" });
  assert.deepEqual(ap.authorize({ ...base, digest: "f".repeat(64) }), { ok: false, reason: "unknown-digest" });

  const { digest } = ap.approve("chrome.exe", { kind: "click", args: { y: 20, x: 10 } }, fd);
  assert.deepEqual(ap.authorize({ ...base, action: { kind: "click", args: { x: 99, y: 20 } }, digest }), { ok: false, reason: "digest-mismatch" });
  assert.deepEqual(ap.authorize({ ...base, frameDigest: "0".repeat(64), digest }), { ok: false, reason: "digest-mismatch" });
  assert.deepEqual(ap.authorize({ ...base, app: "bank.exe", digest }), { ok: false, reason: "restricted-app" });
  assert.deepEqual(ap.authorize({ ...base, app: "other.exe", digest }), { ok: false, reason: "blocked-app" });
  assert.deepEqual(ap.authorize({ ...base, digest }), { ok: true }, "key order does not matter");
  assert.deepEqual(ap.authorize({ ...base, digest }), { ok: false, reason: "used" });

  const second = ap.approve("chrome.exe", { kind: "type", args: { text: "hi" } }, fd);
  now += 5_000;
  assert.deepEqual(ap.authorize({ ...base, action: { kind: "type", args: { text: "hi" } }, digest: second.digest }), { ok: false, reason: "expired" });
});
