import { test } from "node:test";
import assert from "node:assert/strict";
import { deviceLabel, irreversibleAsk, liveDevices, pairDays, pairDevice, publicDevice, trustedDevice } from "./approval-devices.js";

const PHONE = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const DAY = 24 * 60 * 60_000;

test("pairDevice: the token approves from the same browser, even after a browser update, until the days end", () => {
  const now = 1_000_000;
  const p = pairDevice([], PHONE, 30, now);
  assert.equal(p.list.length, 1);
  assert.notEqual(p.device.hash, p.token, "only a hash is kept");
  assert.equal(trustedDevice(p.list, p.token, PHONE, now + DAY)?.id, p.device.id);
  assert.ok(trustedDevice(p.list, p.token, PHONE.replace("131.0.0.0", "132.0.1.5"), now + DAY), "a browser update keeps it");
  assert.equal(trustedDevice(p.list, p.token, PHONE, now + 30 * DAY + 1), undefined, "ended after 30 days");
  assert.equal(p.device.expiresAt, now + 30 * DAY);
});

test("trustedDevice: no token, a wrong one, another browser or a removed device asks for the number again", () => {
  const p = pairDevice([], PHONE, 30);
  assert.equal(trustedDevice(p.list, undefined, PHONE), undefined);
  assert.equal(trustedDevice(p.list, "x".repeat(43), PHONE), undefined);
  assert.equal(trustedDevice(p.list, p.token, "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1"), undefined);
  assert.equal(trustedDevice(p.list.filter((d) => d.id !== p.device.id), p.token, PHONE), undefined);
  assert.equal(trustedDevice([{ ...p.device, hash: "" }], p.token, PHONE), undefined, "a hash sealed on another computer");
});

test("pairDays and liveDevices: the setting is kept between 1 and 365, ended pairings drop", () => {
  assert.equal(pairDays(undefined), 30);
  assert.equal(pairDays(0), 30);
  assert.equal(pairDays(7), 7);
  assert.equal(pairDays(9999), 365);
  const a = pairDevice([], PHONE, 1, 0);
  const b = pairDevice(a.list, PHONE, 10, 0);
  assert.deepEqual(liveDevices(b.list, 2 * DAY).map((d) => d.id), [b.device.id]);
  assert.equal(pairDevice(b.list, PHONE, 10, 2 * DAY).list.length, 2, "pairing drops the ended one");
});

test("publicDevice shows no hashes; deviceLabel names the phone", () => {
  const p = pairDevice([], PHONE, 30);
  const v = publicDevice(p.device, true);
  assert.equal("hash" in v || "ua" in v, false);
  assert.equal(v.current, true);
  assert.equal(deviceLabel(PHONE), "Android · Chrome");
});

test("irreversibleAsk: delete, payment and sending out; a plain read is not", () => {
  assert.equal(irreversibleAsk("run_command", { command: "rm -rf build" }), true);
  assert.equal(irreversibleAsk("browser_click", { text: "Pay now" }), true);
  assert.equal(irreversibleAsk("gmail_send", { to: "someone" }), true);
  assert.equal(irreversibleAsk("read_file", { path: "notes.txt" }), false);
});
