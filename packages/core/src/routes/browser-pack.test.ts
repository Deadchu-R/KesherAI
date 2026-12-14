import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { controlSkipRefusal, packExtension } from "./browser.js";

const folder = join(import.meta.dirname, "../../../../apps/browser-extension");
const manifestOf = (zip: Uint8Array) => JSON.parse(Buffer.from(unzipSync(zip)["manifest.json"]!).toString("utf8")) as Record<string, unknown>;

test("the Chrome package has only Chrome's manifest keys; Firefox's keeps its own", async () => {
  const chrome = manifestOf(await packExtension(folder, "chrome"));
  assert.equal(chrome.sidebar_action, undefined);
  assert.equal(chrome.browser_specific_settings, undefined);
  assert.deepEqual(chrome.background, { service_worker: "background.js" });
  // The Chrome Web Store refuses a description over 132 characters.
  assert.ok(String(chrome.description).length <= 132);
  const firefox = manifestOf(await packExtension(folder, "firefox"));
  assert.deepEqual(firefox.background, { scripts: ["page.js", "image-fit.js", "background.js"] });
  assert.ok(firefox.browser_specific_settings);
});

test("extension 0.3.0: Chrome asks for the debugger only as an optional permission; Firefox's package has none", async () => {
  const chrome = manifestOf(await packExtension(folder, "chrome"));
  assert.deepEqual(chrome.optional_permissions, ["debugger"]);
  assert.ok(!(chrome.permissions as string[]).includes("debugger"));
  assert.ok((chrome.permissions as string[]).includes("tabGroups"));
  const firefox = manifestOf(await packExtension(folder, "firefox"));
  assert.equal(firefox.optional_permissions, undefined);
  assert.ok(!(firefox.permissions as string[]).includes("tabGroups"));
});

test("controlSkipRefusal: approvals are turned off only at the computer, turned back on from anywhere", () => {
  for (const b of [{ skipAllowed: true }, { skipActs: true }, { mode: "skip" }]) {
    assert.match(controlSkipRefusal(b, false) ?? "", /only be turned on at the computer/);
    assert.equal(controlSkipRefusal(b, true), undefined);
  }
  for (const b of [{ skipAllowed: false }, { skipActs: false }, { mode: "manual" }, {}]) assert.equal(controlSkipRefusal(b, false), undefined);
});
