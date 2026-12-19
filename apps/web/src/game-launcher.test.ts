/**
 * Tests for the mobile player shell's logic (game-launcher.ts, GE-22): the joystick state machine (c-33 slop), the FPS
 * counter, the heap gauge toward the iOS 512 MB limit, the phone detection, and the first-touch audio unmute.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  createAudioUnmute,
  createFpsMeter,
  createJoystick,
  heapGauge,
  isMobilePlayer,
  HEAP_DANGER,
  HEAP_WARN,
  IOS_HEAP_LIMIT_MB,
  JOYSTICK_SLOP_PX,
} from "./game-launcher";

const BASE = { cx: 100, cy: 200, radius: 60 };

test("joystick: idle until a finger goes down", () => {
  const stick = createJoystick(BASE);
  assert.equal(stick.state().active, false);
  assert.equal(stick.state().x, 0);
  // Moving without a press does nothing.
  stick.move(160, 200);
  assert.equal(stick.state().x, 0);
});

test("joystick: movement inside the slop radius keeps the stick centred (c-33 touch slop 28 px)", () => {
  const stick = createJoystick(BASE);
  stick.down(100, 200);
  assert.equal(stick.state().active, true);
  stick.move(100 + JOYSTICK_SLOP_PX - 1, 200);
  assert.equal(stick.state().x, 0);
  stick.move(100, 200 + JOYSTICK_SLOP_PX - 1);
  assert.equal(stick.state().y, 0);
});

test("joystick: past the slop it moves; up is +y, clamped to the base radius", () => {
  const stick = createJoystick(BASE);
  stick.down(100, 200);
  stick.move(130, 200);
  assert.ok(stick.state().x > 0.9, "right is +x");
  stick.move(100, 170);
  assert.ok(stick.state().y > 0.9, "up is +y");
  // Far past the base: clamped to 1, not beyond.
  stick.move(100 + 400, 200);
  assert.ok(stick.state().x <= 1.000001 && stick.state().x > 0.99);
  assert.equal(stick.state().y, 0);
  // Straight down is exactly zero: no -0 from the clamped multiplication.
  stick.move(100 + 400, 200 + 1);
  assert.ok(Object.is(stick.state().y, 0), `y is 0, not ${stick.state().y}`);
});

test("joystick: a press away from the centre already moves the stick", () => {
  const stick = createJoystick(BASE);
  stick.down(160, 200);
  assert.ok(stick.state().x > 0.9);
});

test("heap gauge: the text shows whole MB", () => {
  assert.equal(heapGauge(300.6 * 1024 * 1024).text.en, "Memory 301/512 MB");
});

test("joystick: release and cancellation reset it", () => {
  const stick = createJoystick(BASE);
  stick.down(100, 200);
  stick.move(140, 180);
  assert.notEqual(stick.state().x, 0);
  stick.up();
  assert.deepEqual(stick.state(), { active: false, x: 0, y: 0 });
  stick.reset();
  assert.equal(stick.state().active, false);
});

test("fps meter: counts frames, reports FPS once a second", () => {
  let t = 1_000;
  const meter = createFpsMeter(() => t);
  assert.equal(meter.fps(), 0);
  for (let i = 0; i < 60; i += 1) {
    t += 16;
    meter.frame(t);
  }
  // 60 frames of ~16 ms = 960 ms: under a second, still 0.
  assert.equal(meter.fps(), 0);
  t += 100; // now 1060 ms since the last sample
  meter.frame(t);
  assert.equal(meter.fps(), Math.round((60 * 1000) / 1060));
  meter.reset();
  assert.equal(meter.fps(), 0);
});

test("heap gauge: iOS 512 MB limit, states and words", () => {
  const mb = (n: number) => n * 1024 * 1024;
  const ok = heapGauge(mb(100));
  assert.equal(ok.state, "ok");
  assert.equal(ok.mb, 100);
  assert.equal(ok.limitMb, IOS_HEAP_LIMIT_MB);
  assert.equal(ok.text.en, "Memory 100/512 MB");

  const warn = heapGauge(mb(Math.round(IOS_HEAP_LIMIT_MB * HEAP_WARN + 1)));
  assert.equal(warn.state, "warn");
  const danger = heapGauge(mb(Math.round(IOS_HEAP_LIMIT_MB * HEAP_DANGER + 5)));
  assert.equal(danger.state, "danger");
  assert.match(danger.text.he, /512 MB/);

  // No performance.memory (Firefox, or before a frame): unknown, never a wrong number.
  const none = heapGauge(undefined);
  assert.equal(none.state, "unknown");
  assert.equal(none.mb, 0);
});

test("phone detection: a 390 px touch screen is the mobile shell; a desktop is not", () => {
  assert.equal(isMobilePlayer({ width: 390, hasTouch: true }), true);
  assert.equal(isMobilePlayer({ width: 1280, hasTouch: false }), false);
  assert.equal(isMobilePlayer({ width: 1280, hasTouch: false, coarsePointer: true }), true);
});

test("first-touch audio unmute: resumes a suspended context once, on the first touch", async () => {
  const ctx = { state: "suspended", resume: async () => {} };
  let unlocks = 0;
  const unmute = createAudioUnmute(ctx, () => {
    unlocks += 1;
  });
  assert.equal(unmute.unlocked(), false);
  unmute.touch();
  unmute.touch(); // a second touch does nothing
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(unmute.unlocked(), true);
  assert.equal(unlocks, 1);
});

test("first-touch audio unmute: a context that is already running still calls the hook", async () => {
  const ctx = { state: "running", resume: async () => {
    throw new Error("must not resume a running context");
  } };
  let unlocks = 0;
  const unmute = createAudioUnmute(ctx, () => {
    unlocks += 1;
  });
  unmute.touch();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(unlocks, 1);
});