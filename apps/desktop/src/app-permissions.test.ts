import { test } from "node:test";
import assert from "node:assert/strict";
import { allowPermission, originOf } from "./app-permissions.js";

const app = ["http://127.0.0.1:7420"];

test("KesherAI's own pages get what they use", () => {
  for (const p of ["media", "display-capture", "clipboard-read", "fileSystem", "fullscreen", "clipboard-sanitized-write"]) {
    assert.equal(allowPermission(p, "http://127.0.0.1:7420/#/c/abc", app), true, p);
  }
  // A plugin editor served from the app's address (its sandboxed frame's URL is still on it).
  assert.equal(allowPermission("media", "http://127.0.0.1:7420/api/plugin-files/local/sound-editor/ui/index.html", app), true);
  // A check passes the origin alone.
  assert.equal(allowPermission("clipboard-read", "http://127.0.0.1:7420", app), true);
});

test("unknown and unused permissions are denied, even for the app", () => {
  for (const p of ["notifications", "geolocation", "midi", "midiSysex", "pointerLock", "keyboardLock", "idle-detection", "openExternal", "window-management", "storage-access", "top-level-storage-access", "speaker-selection", "mediaKeySystem", "hid", "serial", "usb", "deprecated-sync-clipboard-read", "unknown", "something-new"]) {
    assert.equal(allowPermission(p, "http://127.0.0.1:7420/", app), false, p);
  }
});

test("media, screen capture, clipboard read and files only for the app's own address", () => {
  for (const from of ["https://www.youtube-nocookie.com/embed/x", "http://127.0.0.1:8188/", "http://localhost:7420/", "about:blank", "about:srcdoc", "null", "", undefined, "not a url"]) {
    for (const p of ["media", "display-capture", "clipboard-read", "fileSystem"]) assert.equal(allowPermission(p, from, app), false, `${p} from ${String(from)}`);
  }
});

test("fullscreen and clipboard writes are fine from any frame (the YouTube lecture)", () => {
  assert.equal(allowPermission("fullscreen", "https://www.youtube-nocookie.com/embed/x", app), true);
  assert.equal(allowPermission("clipboard-sanitized-write", undefined, app), true);
});

test("in development both the dev server and the local server count as the app", () => {
  const dev = ["http://localhost:5173", "http://127.0.0.1:7420"];
  assert.equal(allowPermission("media", "http://localhost:5173/#/dictate", dev), true);
  assert.equal(allowPermission("media", "http://127.0.0.1:7420/#/dictate", dev), true);
  assert.equal(allowPermission("media", "http://localhost:5174/", dev), false);
});

test("originOf", () => {
  assert.equal(originOf("http://127.0.0.1:7420/x?y#z"), "http://127.0.0.1:7420");
  assert.equal(originOf("about:blank"), "");
  assert.equal(originOf("null"), "");
  assert.equal(originOf(undefined), "");
});
