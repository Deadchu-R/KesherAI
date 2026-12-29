import { test } from "node:test";
import assert from "node:assert/strict";
import { DriveGuard, PAUSE_BELOW, RESUME_ABOVE, lowSpaceNotice, resumedNotice } from "./drive-guard.js";
import { initUiLang, setUiLang } from "./ui-lang.js";

const GB = 1024 ** 3;

test("DriveGuard: pauses under 20 GB, resumes only above 30 GB (hysteresis)", () => {
  const g = new DriveGuard();
  assert.equal(PAUSE_BELOW, 20 * GB);
  assert.equal(RESUME_ABOVE, 30 * GB);
  assert.deepEqual(g.update(50 * GB), { paused: false, changed: false });
  assert.deepEqual(g.update(20 * GB), { paused: false, changed: false }, "exactly 20 GB is still fine");
  assert.deepEqual(g.update(19.9 * GB), { paused: true, changed: true });
  // Between the lines nothing flips, and no second notice is sent.
  assert.deepEqual(g.update(25 * GB), { paused: true, changed: false });
  assert.deepEqual(g.update(30 * GB), { paused: true, changed: false }, "exactly 30 GB does not resume yet");
  assert.deepEqual(g.update(18 * GB), { paused: true, changed: false });
  assert.deepEqual(g.update(30.1 * GB), { paused: false, changed: true });
  assert.deepEqual(g.update(25 * GB), { paused: false, changed: false }, "after resuming, 25 GB does not pause again");
});

test("DriveGuard: an unreadable drive changes nothing", () => {
  const g = new DriveGuard();
  g.update(1 * GB);
  assert.deepEqual(g.update(undefined), { paused: true, changed: false });
  assert.deepEqual(g.update(NaN), { paused: true, changed: false });
  assert.equal(g.freeBytes, 1 * GB);
});

test("drive notices: one language, chosen when sent (pause and resume)", () => {
  initUiLang(undefined);
  try {
    setUiLang("he");
    assert.deepEqual(lowSpaceNotice(19.9 * GB), {
      title: "הדיסק כמעט מלא — הסוכנים הושהו",
      body: "נשארו 19.9 GB פנויים.",
    });
    assert.deepEqual(resumedNotice(30.1 * GB), {
      title: "יש שוב מקום בדיסק — הסוכנים חזרו לעבוד",
      body: "נשארו 30.1 GB פנויים.",
    });
    setUiLang("en");
    assert.deepEqual(lowSpaceNotice(19.9 * GB), {
      title: "The drive is almost full — agents paused",
      body: "19.9 GB free.",
    });
    assert.deepEqual(resumedNotice(30.1 * GB), {
      title: "Space is back — agents resumed",
      body: "30.1 GB free.",
    });
  } finally {
    initUiLang(undefined);
  }
});
