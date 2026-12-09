import assert from "node:assert/strict";
import { test } from "node:test";
import { addonFile } from "./native-capture.js";

test("addonFile: only inside the app's resources, per platform and arch", () => {
  assert.match(addonFile("/app/resources", "win32", "x64"), /resources[\\/]native[\\/]kesher-remote-capture-win32-x64\.node$/);
});
