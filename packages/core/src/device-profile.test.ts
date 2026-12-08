import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanProfile, heavyBlock, isHeavyJob, localProfile, parseLinuxPower, parsePmset, parseWinBattery, pickJobTarget, pickWithChoice } from "./device-profile.js";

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

test("a running game blocks heavy work on that computer, in the guard and in the pick", () => {
  assert.equal(heavyBlock({ ramMb: 1, vramMb: 24576, power: "ac", game: true }, { kind: "image" }), "game");
  const gaming = { ramMb: 65536, vramMb: 24576, power: "ac" as const, game: true };
  assert.deepEqual(pickJobTarget({ kind: "image" }, gaming, []), { target: "none", reason: "game", heavy: true });
  assert.deepEqual(pickJobTarget({ kind: "image" }, gaming, [{ ...PC, id: "pc" }]), { target: "peer", reason: "game", heavy: true, id: "pc", name: "Desk-PC" });
  assert.equal(cleanProfile({ ramMb: 1, game: true })?.game, true);
});

test("the chat's choice: none or a light job is the automatic pick; a pin is honoured or refused with a reason", () => {
  const strong = { ramMb: 65536, vramMb: 24576, power: "ac" as const };
  const laptop = { ramMb: 16384, vramMb: 4096, battery: true, power: "battery" as const };
  const pcPin = `device-${PC.id.slice(0, 8)}` as const;
  assert.deepEqual(pickWithChoice({ kind: "image" }, strong, [PC], undefined), pickJobTarget({ kind: "image" }, strong, [PC]));
  assert.deepEqual(pickWithChoice({ kind: "chat", modelB: 3 }, strong, [PC], pcPin), { target: "here", reason: "light", heavy: false }, "light work ignores a pin");
  // A pin to the other computer wins over "this one can".
  assert.deepEqual(pickWithChoice({ kind: "image" }, strong, [PC], pcPin), { target: "peer", reason: "pinned", heavy: true, id: "pc", name: "Desk-PC" });
  // A pin to this computer.
  assert.deepEqual(pickWithChoice({ kind: "video" }, strong, [PC], "here"), { target: "here", reason: "fits", heavy: true });
  // Refused: this laptop on battery -> the automatic pick (the strong PC), with the refusal named.
  assert.deepEqual(pickWithChoice({ kind: "image" }, laptop, [PC], "here"), { target: "peer", reason: "battery", heavy: true, id: "pc", name: "Desk-PC", refused: "light" });
  // Refused: the pinned computer runs a game -> falls back to this computer, never silently.
  const busy = { ...PC, profile: { ...PC.profile, game: true } };
  assert.deepEqual(pickWithChoice({ kind: "image" }, strong, [busy], pcPin), { target: "here", reason: "fits", heavy: true, refused: "game-running", asked: "Desk-PC" });
  // Refused: offline, unknown hardware, too small for what the job asks, and a computer that is not in the list.
  assert.equal(pickWithChoice({ kind: "image" }, strong, [{ ...PC, online: false }], pcPin).refused, "offline");
  assert.equal(pickWithChoice({ kind: "image" }, strong, [{ ...PC, profile: undefined }], pcPin).refused, "unknown-computer");
  assert.equal(pickWithChoice({ kind: "video", minVramMb: 30000 }, strong, [PC], pcPin).refused, "too-small");
  assert.equal(pickWithChoice({ kind: "image" }, strong, [PC], "device-zzzzzzzz").refused, "unknown-computer");
  // Here running a game: a pin to "here" is refused too, and with nowhere else the answer is none.
  assert.deepEqual(pickWithChoice({ kind: "image" }, { ...strong, game: true }, [], "here"), { target: "none", reason: "game", heavy: true, refused: "game-running" });
});
