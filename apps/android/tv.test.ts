import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/**
 * Source guards for the TV module (apps/android/tv). No JVM test setup, so these check the Play 2026 TV
 * manifest/ABI rules that must not come back out.
 */
const gradle = readFileSync(new URL("./tv/build.gradle", import.meta.url), "utf8");
const manifest = readFileSync(new URL("./tv/src/main/AndroidManifest.xml", import.meta.url), "utf8");
const main = readFileSync(new URL("./tv/src/main/kotlin/dev/kesherai/tv/MainActivity.kt", import.meta.url), "utf8");
const banner = readFileSync(new URL("./tv/src/main/res/drawable/kesher_tv_banner.xml", import.meta.url), "utf8");

test("the TV module builds with minSdk 28 and targetSdk 34+", () => {
  assert.match(gradle, /minSdk = 28/);
  assert.match(gradle, /targetSdk = 34/);
});

test("the TV launcher entry is LEANBACK_LAUNCHER, not the phone LAUNCHER", () => {
  assert.match(manifest, /android:name="android\.intent\.category\.LEANBACK_LAUNCHER"/);
  assert.doesNotMatch(manifest, /android:name="android\.intent\.category\.LAUNCHER"/);
});

test("every hardware declaration is required=false, so the app installs on TVs without a touch screen", () => {
  const features = manifest.match(/<uses-feature[^>]*>/g) ?? [];
  assert.ok(features.length > 0, "no uses-feature declarations");
  for (const feature of features) assert.match(feature, /android:required="false"/, feature);
});

test("the TV banner is 320x180 and the activity is locked to landscape", () => {
  assert.match(manifest, /android:banner="@drawable\/kesher_tv_banner"/);
  assert.match(banner, /android:width="320dp"/);
  assert.match(banner, /android:height="180dp"/);
  assert.match(manifest, /android:screenOrientation="landscape"/);
});

test("the home screen pads 5% overscan and the module uses zero Leanback artifacts", () => {
  assert.match(main, /configuration\.screenWidthDp \* 0\.05/);
  // No Leanback dependency or import: only the androidx.tv Compose-for-TV artifacts.
  assert.doesNotMatch(gradle, /androidx\.leanback/i);
  assert.doesNotMatch(main, /androidx\.leanback/i);
});
