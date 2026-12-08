import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanProfile, heavyBlock, isHeavyJob, localProfile, parseLinuxPower, parsePmset, parseWinBattery, pickJobTarget } from "./device-profile.js";

const PC = { id: "pc", name: "Desk-PC", online: true, profile: { ramMb: 65536, vramMb: 24576, power: "ac" as const } };

test("heavy jobs: media kinds, chat models over 8B, large graphics memory", () => {
  assert.equal(isHeavyJob({ kind: "image" }), true);
  assert.equal(isHeavyJob({ kind: "3d" }), true);
  assert.equal(isHeavyJob({ kind: "chat", modelB: 8 }), false);
  assert.equal(isHeavyJob({ kind: "chat", modelB: 14 }), true);
  assert.equal(isHeavyJob({ kind: "code", minVramMb: 12000 }), true);
  assert.equal(isHeavyJob({ kind: "code" }), false);
});

test("the laptop guard: never heavy on battery, nor short of graphics memory, nor unknown", () => {
  assert.equal(heavyBlock({ ramMb: 1, vramMb: 24576, power: "battery" }, { kind: "image" }), "battery");
  assert.equal(heavyBlock({ ramMb: 1, vramMb: 4096, power: "ac" }, { kind: "image" }), "low-vram");
  assert.equal(heavyBlock({ ramMb: 1, vramMb: 8192, power: "ac" }, { kind: "video", minVramMb: 12000 }), "low-vram");
  assert.equal(heavyBlock(undefined, { kind: "image" }), "low-vram");
  assert.equal(heavyBlock({ ramMb: 1, vramMb: 8192 }, { kind: "image" }), undefined, "power unknown (a desktop): allowed");
});

test("the pick: light here, heavy to the strongest online computer, none when nothing fits", () => {
  const laptop = { ramMb: 16384, vramMb: 4096, battery: true, power: "battery" as const };
  assert.deepEqual(pickJobTarget({ kind: "chat", modelB: 3 }, laptop, [PC]), { target: "here", reason: "light", heavy: false });
  assert.deepEqual(pickJobTarget({ kind: "image" }, laptop, [PC]), { target: "peer", reason: "battery", heavy: true, id: "pc", name: "Desk-PC" });
  assert.deepEqual(pickJobTarget({ kind: "image" }, laptop, [{ ...PC, online: false }]), { target: "none", reason: "battery", heavy: true });
  assert.deepEqual(pickJobTarget({ kind: "image" }, laptop, [{ ...PC, profile: undefined }]), { target: "none", reason: "battery", heavy: true }, "a peer without a profile is not trusted with heavy work");
  assert.deepEqual(pickJobTarget({ kind: "image" }, PC.profile, []), { target: "here", reason: "fits", heavy: true });
});

test("profiles from Drive are checked", () => {
  assert.equal(cleanProfile(null), undefined);
  assert.equal(cleanProfile({ vramMb: 8192 }), undefined, "no RAM: not a profile");
  assert.deepEqual(cleanProfile({ ramMb: 16384.4, vramMb: -1, battery: "yes", power: "nuclear", extra: 1 }), { ramMb: 16384 });
  assert.deepEqual(cleanProfile({ ramMb: 8192, vramMb: 4096, battery: true, power: "battery" }), { ramMb: 8192, vramMb: 4096, battery: true, power: "battery" });
  assert.equal(cleanProfile({ ramMb: Infinity }), undefined);
});

test("power readers: Linux sysfs, macOS pmset, Windows Win32_Battery", () => {
  assert.deepEqual(parseLinuxPower([]), { battery: false, power: "ac" });
  assert.deepEqual(parseLinuxPower([{ type: "Mains", online: "0" }, { type: "Battery", status: "Discharging" }]), { battery: true, power: "battery" });
  assert.deepEqual(parseLinuxPower([{ type: "Mains", online: "1" }, { type: "Battery", status: "Charging" }]), { battery: true, power: "ac" });
  assert.deepEqual(parseLinuxPower([{ type: "Battery", status: "Unknown" }]), { battery: true });
  assert.deepEqual(parsePmset("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t80%; discharging"), { battery: true, power: "battery" });
  assert.deepEqual(parsePmset("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged"), { battery: true, power: "ac" });
  assert.deepEqual(parsePmset("Now drawing from 'AC Power'"), { battery: false, power: "ac" });
  assert.deepEqual(parseWinBattery(""), { battery: false, power: "ac" });
  assert.deepEqual(parseWinBattery("1\r\n"), { battery: true, power: "battery" });
  assert.deepEqual(parseWinBattery("2"), { battery: true, power: "ac" });
});

test("this computer's profile joins memory, graphics memory and power", async () => {
  const p = await localProfile(async () => 24576.4, async () => ({ battery: false, power: "ac" }));
  assert.ok(p.ramMb > 0);
  assert.equal(p.vramMb, 24576);
  assert.equal(p.power, "ac");
  const q = await localProfile(async () => { throw new Error("no gpu"); }, async () => undefined);
  assert.equal(q.vramMb, undefined);
  assert.equal(q.power, undefined);
});

test("the profile carries a running game, and only a true flag survives cleaning", async () => {
  assert.equal((await localProfile(async () => 0, async () => undefined, () => true)).game, true);
  assert.equal((await localProfile(async () => 0, async () => undefined)).game, undefined);
  assert.equal(cleanProfile({ ramMb: 1024, game: true })?.game, true);
  assert.equal(cleanProfile({ ramMb: 1024, game: "yes" })?.game, undefined);
});
