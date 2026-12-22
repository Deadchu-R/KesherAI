import { test } from "node:test";
import assert from "node:assert/strict";
import { androidCommand, apkStartExe } from "./android-test.js";

const exe = "X:\\apkstart\\ApkStart.exe";

test("androidCommand builds the ApkStart and adb commands", () => {
  assert.equal(androidCommand("install", { apk: "C:\\a\\app.apk" }, exe), `"${exe}" "C:\\a\\app.apk"`);
  assert.equal(androidCommand("launch", { package: "app.kesher.phone" }, exe), `"${exe}" --launch app.kesher.phone`);
  assert.equal(androidCommand("tap", { x: 10, y: 20 }, exe), "adb shell input tap 10 20");
  assert.equal(androidCommand("type", { text: "hi there" }, exe), 'adb shell input text "hi%sthere"');
  assert.equal(androidCommand("key", { key: "KEYCODE_BACK" }, exe), "adb shell input keyevent KEYCODE_BACK");
  assert.match(androidCommand("screenshot", { out: "C:\\p\\s.png" }, exe), /screencap.*&& adb pull .* "C:\\p\\s\.png"$/);
});

test("androidCommand refuses unsafe values", () => {
  assert.throws(() => androidCommand("launch", { package: "x; calc" }, exe));
  assert.throws(() => androidCommand("type", { text: "a & calc" }, exe));
  assert.throws(() => androidCommand("tap", { x: -1, y: 2 }, exe));
  assert.throws(() => androidCommand("install", { apk: 'a"b.apk' }, exe));
  assert.throws(() => androidCommand("key", { key: "BACK; x" }, exe));
});

test("apkStartExe honours KESHER_APKSTART_DIR", () => {
  assert.match(apkStartExe({ KESHER_APKSTART_DIR: "D:\\x" }), /ApkStart\.exe$/);
  assert.ok(apkStartExe({ KESHER_APKSTART_DIR: "D:\\x" }).includes("D:"));
});
