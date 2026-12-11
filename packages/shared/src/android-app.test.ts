import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ANDROID_APP_HOST, ANDROID_APP_ORIGIN, isAndroidAppOrigin } from "./android-app.js";

test("the app's address matches the Android app's settings", () => {
  const config = JSON.parse(readFileSync(new URL("../../../apps/android/capacitor.config.json", import.meta.url), "utf8")) as { server: { androidScheme: string; hostname: string } };
  assert.equal(config.server.androidScheme, "https");
  assert.equal(config.server.hostname, ANDROID_APP_HOST);
  assert.equal(ANDROID_APP_ORIGIN, `https://${ANDROID_APP_HOST}`);
});

test("only the app's exact origin counts", () => {
  assert.equal(isAndroidAppOrigin(ANDROID_APP_ORIGIN), true);
  assert.equal(isAndroidAppOrigin(`${ANDROID_APP_ORIGIN}/`), true);
  for (const bad of ["http://localhost", "https://localhost", "http://localhost/", `http://${ANDROID_APP_HOST}`, `${ANDROID_APP_ORIGIN}.evil.com`, `${ANDROID_APP_ORIGIN}:8443`, "", null, undefined]) {
    assert.equal(isAndroidAppOrigin(bad), false, String(bad));
  }
});
