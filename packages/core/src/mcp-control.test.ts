import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { attachMode, CONTROL_TOKEN, pathAllowed } from "./mcp-control.js";

test("no header is headless; live needs the toggle and the token", () => {
  assert.equal(attachMode(false, undefined), "headless");
  assert.equal(attachMode(false, CONTROL_TOKEN), "denied");
  assert.equal(attachMode(true, "wrong"), "denied");
  assert.equal(attachMode(true, CONTROL_TOKEN), "live");
});

test("--allow-path blocks secrets and outside paths", () => {
  const home = join("/home", "u");
  const work = join(home, "work");
  assert.equal(pathAllowed(join(work, "a.ts"), [work], home), true);
  assert.equal(pathAllowed(join(work, ".env"), [work], home), false);
  assert.equal(pathAllowed(join(home, ".ssh", "id_rsa"), [home], home), false);
  assert.equal(pathAllowed(join(home, "other", "a.ts"), [work], home), false);
});
