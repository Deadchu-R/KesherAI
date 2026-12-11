import { test } from "node:test";
import assert from "node:assert/strict";
import { ACTION_COPY, DEBUG_OFF_REMINDER, actionSends, debugOffLine, diagnose, installAction, isConnectionRefused } from "./wear-diagnose";
import { PROBLEM_COPY, type WearProblem } from "./wear-install";

const bundled = { available: true, versionCode: 412, versionName: "0.6.610 (412)" };

test("version diff: install, update, up to date, newer on the watch, unavailable", () => {
  assert.equal(installAction({ bundled, watchVersion: -1 }), "install");
  assert.equal(installAction({ bundled, watchVersion: -2 }), "install");
  assert.equal(installAction({ bundled, watchVersion: -2, watchAppFound: true }), "update");
  assert.equal(installAction({ bundled, watchVersion: 400 }), "update");
  assert.equal(installAction({ bundled, watchVersion: 412 }), "upToDate");
  assert.equal(installAction({ bundled, watchVersion: 413 }), "newerOnWatch");
  assert.equal(installAction({ bundled: { ...bundled, available: false }, watchVersion: -1 }), "unavailable");
  assert.equal(installAction({ bundled: { ...bundled, versionCode: 0 }, watchVersion: -1 }), "unavailable");
  assert.ok(actionSends("install") && actionSends("update"));
  assert.ok(!actionSends("upToDate") && !actionSends("newerOnWatch") && !actionSends("unavailable"));
  assert.equal(ACTION_COPY.upToDate[1], "Up to date");
});

test("every problem has a diagnosis; fixable ones offer a recovery button", () => {
  for (const p of Object.keys(PROBLEM_COPY) as WearProblem[]) {
    const d = diagnose({ status: "ERROR", problem: p }, true);
    assert.ok(d && d.cause === PROBLEM_COPY[p][0], p);
    for (const r of d.recovery) assert.match(r.label[0], /[֐-׿]/, `${p} ${r.action}`);
  }
  const main = (p: WearProblem) => diagnose({ status: "ERROR", problem: p }, false)?.recovery[0]?.action;
  assert.equal(main("WRONG_CODE"), "newCode");
  assert.equal(main("PAIRING_CLOSED"), "newCode");
  assert.equal(main("NOT_PAIRED"), "pairAgain");
  assert.equal(main("NOT_ON_WIFI"), "checkNetwork");
  assert.equal(main("UNREACHABLE"), "fixAddress");
  assert.equal(main("VERSION_MISMATCH"), "retry");
  assert.equal(main("DROPPED"), "retry");
  assert.equal(main("DOWNGRADE"), undefined);
  assert.equal(diagnose({ status: "IDLE", problem: "WRONG_CODE" }, false), null);
  assert.equal(diagnose({ status: "ERROR" }, false), null);
});

test("connection refused gets the port hint; network problems get the phone's network hint", () => {
  const detail = "ConnectException: failed to connect to /192.168.1.50 (port 41235): connect failed: ECONNREFUSED (Connection refused)";
  assert.ok(isConnectionRefused(detail));
  assert.ok(!isConnectionRefused("SocketTimeoutException: timeout"));
  assert.ok(!isConnectionRefused(undefined));
  assert.match(diagnose({ status: "ERROR", problem: "UNREACHABLE", detail }, false)?.hint ?? "", /refused that port/);
  assert.equal(diagnose({ status: "ERROR", problem: "UNREACHABLE", detail: "SocketTimeoutException" }, false)?.hint, "");
  const vpn = { networkHint: "VPN_ON" as const, networkHintText: { he: "VPN דלוק", en: "A VPN is on" } };
  assert.equal(diagnose({ status: "ERROR", problem: "UNREACHABLE", ...vpn }, false)?.hint, "A VPN is on");
  assert.equal(diagnose({ status: "ERROR", problem: "WRONG_CODE", ...vpn }, false)?.hint, "");
  assert.match(diagnose({ status: "ERROR", problem: "VERSION_MISMATCH" }, false)?.hint ?? "", /uninstall/);
});

test("the debugging-off reminder names both switches, in both languages", () => {
  const en = DEBUG_OFF_REMINDER.steps.map((w) => w[1]).join(" ");
  assert.ok(en.includes("Wireless debugging") && en.includes("ADB debugging"));
  for (const w of [DEBUG_OFF_REMINDER.title, DEBUG_OFF_REMINDER.why, ...DEBUG_OFF_REMINDER.steps]) assert.match(w[0], /[֐-׿]/);
  assert.match(DEBUG_OFF_REMINDER.why[1], /battery/);
  assert.match(debugOffLine(false), /Wireless debugging/);
  assert.match(debugOffLine(true), /[֐-׿]/);
});
