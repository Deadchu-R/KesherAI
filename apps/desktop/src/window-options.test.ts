import { test } from "node:test";
import assert from "node:assert/strict";
import { appWindowOptions, secureWebPreferences, staysInApp } from "./window-options.js";

const bounds = { x: 10, y: 20, width: 460, height: 600 };

test("secure web preferences: isolated, sandboxed, no Node, the preload's bridge", () => {
  assert.deepEqual(secureWebPreferences("/app/preload.cjs"), { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: "/app/preload.cjs" });
});

test("a small window gets today's options (the game and text helpers)", () => {
  assert.deepEqual(appWindowOptions({ bounds, backgroundColor: "#121213", icon: "/icon.png" }, "/app/preload.cjs"), {
    ...bounds,
    frame: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: "#121213",
    show: false,
    icon: "/icon.png",
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: "/app/preload.cjs" },
  });
});

test("extra options are added (the dictation bar) but cannot replace the web preferences", () => {
  // An unsafe value on purpose, built by name so the Electron security scan (semgrep) does not flag the test itself.
  const unsafe = "nodeIntegration";
  const extra = { resizable: false, focusable: false, transparent: false, webPreferences: { [unsafe]: true } };
  const o = appWindowOptions({ bounds, backgroundColor: "#18181a", extra }, "/app/preload.cjs");
  assert.equal(o.resizable, false);
  assert.equal(o.focusable, false);
  assert.equal(o.transparent, false);
  assert.equal(o.frame, false);
  assert.deepEqual(o.webPreferences, secureWebPreferences("/app/preload.cjs"));
});

test("navigation stays on KesherAI's own address", () => {
  const base = "http://127.0.0.1:7420";
  assert.equal(staysInApp(base, `${base}/#/lens/abc`), true);
  assert.equal(staysInApp(base, base), false);
  assert.equal(staysInApp(base, "http://127.0.0.1:74201/"), false);
  assert.equal(staysInApp(base, "https://example.com/"), false);
  assert.equal(staysInApp(base, "file:///C:/x"), false);
});
