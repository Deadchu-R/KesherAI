/**
 * electron-builder's afterPack check for release builds (KESHER_REQUIRE_KESHERD=1, set by release.yml): the packed app
 * holds the kesherd program where the app looks for it. Throwing fails the build before any installer is made, so a
 * release can never leave kesherd out without anyone noticing. A developer's own build does not set the variable.
 */
/* eslint-disable @typescript-eslint/no-require-imports -- electron-builder loads this file as CommonJS */
const { statSync } = require("node:fs");
const { join } = require("node:path");

/**
 * @param resources - The packed app's resources folder.
 * @param platform - "win32" or "linux".
 */
function requireKesherd(resources, platform) {
  const file = join(resources, "kesherd", platform === "win32" ? "kesherd.exe" : "kesherd");
  let size = 0;
  try {
    size = statSync(file).size;
  } catch {
    // Not there.
  }
  if (!size) throw new Error(`kesherd is not in the installer: ${file} is missing or empty.`);
}

exports.requireKesherd = requireKesherd;
exports.afterPack = async (context) => {
  if (process.env.KESHER_REQUIRE_KESHERD !== "1") return;
  requireKesherd(context.packager.getResourcesDir(context.appOutDir), context.electronPlatformName);
};
