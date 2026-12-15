import { deepEqual, equal } from "node:assert/strict";
import { test } from "node:test";
import { windowMaterialOptions } from "./window-material.js";

test("Windows enables Mica from Windows 11 22H2", () => {
  deepEqual(windowMaterialOptions("win32", "10.0.19045"), {});
  deepEqual(windowMaterialOptions("win32", "10.0.22000"), {});
  equal(windowMaterialOptions("win32", "10.0.22621").backgroundMaterial, "mica");
});

test("only macOS 26 and newer use a transparent AppKit window", () => {
  deepEqual(windowMaterialOptions("darwin", "24.6.0"), {});
  deepEqual(windowMaterialOptions("darwin", "25.0.0"), { backgroundColor: "#00000000", transparent: true });
  equal(windowMaterialOptions("darwin", "26.0.0").vibrancy, undefined);
  deepEqual(windowMaterialOptions("linux", "25.0.0"), {});
});
