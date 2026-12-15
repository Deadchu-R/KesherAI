import { test } from "node:test";
import assert from "node:assert/strict";
import { STEP_COPY, PROBLEM_COPY, WEAR_STEPS, cleanAddress, cleanCode, typingAddress, isLocalAddress, problemText, versionLine, installStatusLine, versionRows, diagnosticsText, type WearState } from "./wear-install";

test("every step and problem has Hebrew and English, and steps warn about something", () => {
  for (const s of WEAR_STEPS) {
    const c = STEP_COPY[s];
    for (const w of [c.title, ...c.how, ...c.warn]) {
      assert.ok(w[0].trim() && w[1].trim(), s);
      assert.match(w[0], /[֐-׿]/, `${s} Hebrew`);
    }
    assert.ok(c.how.length >= 1, s);
  }
  for (const [code, w] of Object.entries(PROBLEM_COPY)) assert.ok(w[0] && w[1], code);
  assert.equal(problemText("NOPE", false), PROBLEM_COPY.OTHER[1]);
  assert.equal(problemText(undefined, true), "");
});

test("the safety warnings Roee asked for are there", () => {
  const all = WEAR_STEPS.flatMap((s) => STEP_COPY[s].warn.map((w) => w[1])).join(" ");
  for (const needle of ["30%", "same key", "Nothing leaves", "turn it off", "Keep the watch screen on", "Do not leave this screen"]) {
    assert.ok(all.includes(needle), needle);
  }
});

test("code and address cleanup", () => {
  assert.equal(cleanCode(" 48 29-10 7"), "482910");
  assert.equal(cleanCode("٤٨٢٩١٠"), "482910");
  assert.equal(cleanAddress(" 192.168.1.50 : 41235. "), "192.168.1.50:41235");
  assert.ok(isLocalAddress("192.168.1.50:41235"));
  assert.ok(isLocalAddress("10.0.0.2:5555"));
  assert.ok(!isLocalAddress("8.8.8.8:5555"));
  assert.ok(!isLocalAddress("192.168.1.50"));
  assert.ok(!isLocalAddress("192.168.1.50:70000"));
});

test("version line: install, update, already current, missing", () => {
  const bundled = { available: true, versionCode: 412, versionName: "0.6.610 (412)" };
  assert.match(versionLine({ bundled, watchVersion: -2 }, false), /Watch app in this phone/);
  assert.match(versionLine({ bundled, watchVersion: 400 }, false), /Updates the watch/);
  assert.match(versionLine({ bundled, watchVersion: 412 }, true), /כבר/);
  assert.equal(versionLine({ bundled: { ...bundled, available: false }, watchVersion: -1 }, false), PROBLEM_COPY.NO_APK_IN_BUILD[1]);
});

test("typing an address keeps a last dot or colon, so the user can go on typing", () => {
  assert.equal(typingAddress("192.168.1."), "192.168.1.");
  assert.equal(typingAddress("192.168.1.50:"), "192.168.1.50:");
  assert.equal(typingAddress(" 192.168.1.50 : 4123 "), "192.168.1.50:4123");
  assert.equal(typingAddress("192,168,1,50\u003a41235"), "192.168.1.50:41235");
  assert.equal(cleanAddress("192.168.1.50:41235."), "192.168.1.50:41235");
});

test("version rows compare the phone's watch app with the watch's", () => {
  const bundled = { available: true, versionCode: 412, versionName: "0.6.610" };
  const rows = versionRows({ bundled, watchVersion: 400 }, false);
  assert.deepEqual(rows.map((r) => r.value), ["0.6.610 (412)", "400"]);
  assert.equal(versionRows({ bundled, watchVersion: -1 }, false)[1]?.value, "Not installed");
  assert.equal(versionRows({ bundled, watchVersion: -2, watchAppFound: true }, false)[1]?.value, "Installed, version unknown");
  assert.equal(versionRows({ bundled, watchVersion: 412, verifiedVersion: "0.6.610 (412)" }, true).length, 3);
  assert.equal(versionRows({ bundled: { ...bundled, available: false }, watchVersion: -2 }, false)[0]?.value, "None");
});

test("diagnostics text has the versions and problem but no addresses or watch name", () => {
  const s: WearState = {
    step: "INSTALL", status: "ERROR", problem: "UNREACHABLE", detail: "connect 192.168.1.50:41235 refused", percent: 0,
    askOnWatch: false, canNext: false, canBack: true, revision: 3, watchName: "Galaxy Watch6 (ABCD)", watchChecked: true,
    phoneOnWifi: true, paired: true, installed: false, pairAddress: "192.168.1.50:37123", connectAddress: "192.168.1.50:41235",
    watchVersion: 400, phoneSupported: true, bundled: { available: true, versionCode: 412, versionName: "0.6.610" },
  };
  const t = diagnosticsText(s);
  assert.match(t, /problem: UNREACHABLE/);
  assert.match(t, /On the watch: 400/);
  assert.match(t, /<address>/);
  assert.doesNotMatch(t, /192\.168|Galaxy/);
});

test("install status: connecting, sending, checking the version, done with the checked version", () => {
  const base = { status: "WORKING" as const, percent: 0, installed: false };
  assert.match(installStatusLine(base, false), /Connecting/);
  assert.match(installStatusLine({ ...base, percent: 42 }, false), /42%/);
  assert.match(installStatusLine({ ...base, percent: 100, verifying: true }, true), /בודק/);
  assert.match(installStatusLine({ status: "DONE", percent: 100, installed: true, verifiedVersion: "0.6.610 (412)" }, false), /checked: version 0\.6\.610 \(412\)/);
  assert.equal(installStatusLine({ status: "DONE", percent: 100, installed: true }, false), "Installed on the watch.");
  assert.equal(installStatusLine({ status: "IDLE", percent: 0, installed: false }, false), "");
  assert.match(problemText("VERSION_MISMATCH", true), /[֐-׿]/);
  assert.match(problemText("VERSION_MISMATCH", false), /not the one that was sent/);
});
