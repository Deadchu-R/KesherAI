import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser script, it sets globalThis.KRuler
import "../../../plugins/video-editor/ui/ruler.js";

type Tick = { t: number; x: number; label: string; major: boolean };
const R = (globalThis as unknown as {
  KRuler: {
    MIN_LABEL_PX: number;
    pickStep(pxPerSec: number): number;
    formatTime(sec: number, showHours?: boolean, showTenths?: boolean): string;
    ticks(duration: number, pxPerSec: number, width: number, scroll?: number): Tick[];
  };
}).KRuler;

test("returns empty for invalid or empty inputs and when scrolled past the end", () => {
  assert.deepEqual(R.ticks(0, 10, 500, 0), []);
  assert.deepEqual(R.ticks(-5, 10, 500, 0), []);
  assert.deepEqual(R.ticks(60, 0, 500, 0), []);
  assert.deepEqual(R.ticks(60, 10, 0, 0), []);
  assert.deepEqual(R.ticks(Number.NaN, 10, 500, 0), []);
  assert.deepEqual(R.ticks(60, 10, 500, 601), []);
});

test("major tick labels are never closer than 60 px across zoom levels", () => {
  assert.equal(R.MIN_LABEL_PX, 60);
  const zooms = [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 2, 5, 10, 25, 60, 120, 300, 600, 1200];
  for (const pxPerSec of zooms) {
    const duration = Math.max(60, 2000 / pxPerSec);
    const all = R.ticks(duration, pxPerSec, 1200, 0);
    const majors = all.filter((tick) => tick.major);
    assert.ok(majors.length >= 1, `expected major ticks at pxPerSec=${pxPerSec}`);
    for (const m of majors) {
      assert.ok(m.label.length > 0, `major tick missing label at pxPerSec=${pxPerSec}`);
    }
    for (let i = 1; i < majors.length; i++) {
      const gap = majors[i]!.x - majors[i - 1]!.x;
      assert.ok(gap >= 60 - 1e-6, `gap ${gap}px < 60px at pxPerSec=${pxPerSec}`);
    }
    for (const tick of all) {
      if (!tick.major) assert.equal(tick.label, "");
      assert.ok(tick.x >= 0 && tick.x <= 1200, `x=${tick.x} outside viewport`);
      assert.ok(tick.t >= 0 && tick.t <= duration, `t=${tick.t} outside duration`);
    }
  }
});

test("viewport scrolling only returns visible ticks positioned relative to scroll", () => {
  const result = R.ticks(60, 10, 300, 100);
  const majors = result.filter((tick) => tick.major);
  assert.deepEqual(
    majors.map((m) => ({ t: m.t, x: m.x, label: m.label })),
    [
      { t: 10, x: 0, label: "0:10" },
      { t: 20, x: 100, label: "0:20" },
      { t: 30, x: 200, label: "0:30" },
      { t: 40, x: 300, label: "0:40" },
    ],
  );
  // Negative scroll clamps to 0.
  const clamped = R.ticks(60, 10, 100, -50);
  assert.equal(clamped[0]?.t, 0);
  assert.equal(clamped[0]?.x, 0);
});

test("formats m:ss for videos under an hour and h:mm:ss for long videos", () => {
  assert.equal(R.formatTime(0), "0:00");
  assert.equal(R.formatTime(5), "0:05");
  assert.equal(R.formatTime(65), "1:05");
  assert.equal(R.formatTime(59.9), "1:00");
  assert.equal(R.formatTime(59.96, false, true), "1:00");
  assert.equal(R.formatTime(1.5, false, true), "0:01.5");
  assert.equal(R.formatTime(0, true), "0:00:00");
  assert.equal(R.formatTime(3665, true), "1:01:05");
  assert.equal(R.formatTime(3665, false), "1:01:05");

  const shortVideo = R.ticks(180, 2, 400, 0).filter((t) => t.major);
  assert.deepEqual(shortVideo.slice(0, 3).map((t) => t.label), ["0:00", "0:30", "1:00"]);

  const longVideo = R.ticks(7200, 0.1, 800, 0).filter((t) => t.major);
  assert.deepEqual(longVideo.slice(0, 4).map((t) => t.label), ["0:00:00", "0:10:00", "0:20:00", "0:30:00"]);
  assert.equal(longVideo[longVideo.length - 1]?.label, "2:00:00");
});

test("zoomed-in ruler uses sub-second major ticks with tenths in labels", () => {
  assert.equal(R.pickStep(600), 0.1);
  const zoomed = R.ticks(2, 600, 400, 0).filter((t) => t.major);
  assert.deepEqual(
    zoomed.slice(0, 5).map((m) => ({ t: m.t, x: m.x, label: m.label })),
    [
      { t: 0, x: 0, label: "0:00" },
      { t: 0.1, x: 60, label: "0:00.1" },
      { t: 0.2, x: 120, label: "0:00.2" },
      { t: 0.3, x: 180, label: "0:00.3" },
      { t: 0.4, x: 240, label: "0:00.4" },
    ],
  );
  // Minor ticks between 0 and 0.1 at 0.05 s (30 px apart >= 10 px).
  const all = R.ticks(2, 600, 120, 0);
  assert.equal(all.filter((t) => !t.major).length, 2);
  assert.equal(all[1]?.t, 0.05);
  assert.equal(all[1]?.x, 30);
});

test("extremely zoomed-out timeline scales beyond one-hour steps", () => {
  const step = R.pickStep(0.005); // 1 hour = 18 px < 60 px, so must pick larger
  assert.ok(step * 0.005 >= 60);
  const ticks = R.ticks(step * 4, 0.005, 500, 0).filter((t) => t.major);
  assert.ok(ticks.length >= 2);
  assert.ok(ticks[1]!.x - ticks[0]!.x >= 60);
  assert.match(ticks[1]!.label, /^\d+:\d{2}:\d{2}$/);
});
