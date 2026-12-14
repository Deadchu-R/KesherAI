import assert from "node:assert/strict";
import { test } from "node:test";
import { isMiniAppHotkey, isMiniAppRelPath, MINI_APP_PAGE_CSP, miniAppPermissionChanges, miniAppPermissionWithin, parseMiniAppManifest } from "./mini-app.js";

const good = () => ({
  schema: 1,
  id: "budget-board",
  name: " Budget board ",
  permission: "files",
  pages: [{ id: "main", title: "Main", entry: "pages/main.html" }],
  tools: [{ name: "add_expense", description: "Adds one expense", permission: "sandboxed" }],
  artifacts: [{ id: "data", path: "data/expenses.json", version: 3, sha256: "a".repeat(64) }],
  autostart: true,
  hotkey: "Ctrl+Shift+B",
});

const errorsOf = (x: unknown): string[] => {
  const r = parseMiniAppManifest(x);
  assert.equal(r.ok, false);
  return r.ok ? [] : r.errors;
};

test("parses a good manifest and trims the name", () => {
  const r = parseMiniAppManifest(good());
  assert.ok(r.ok);
  assert.equal(r.manifest.name, "Budget board");
  assert.equal(r.manifest.autostart, true);
  assert.equal(r.manifest.hotkey, "Ctrl+Shift+B");
  assert.equal(r.manifest.artifacts[0]!.version, 3);
});

test("defaults: no lists, autostart false, no hotkey", () => {
  const r = parseMiniAppManifest({ schema: 1, id: "ab", name: "A", permission: "sandboxed" });
  assert.ok(r.ok);
  assert.deepEqual(r.manifest.pages, []);
  assert.equal(r.manifest.autostart, false);
  assert.equal("hotkey" in r.manifest, false);
});

test("refuses non-objects and wrong schema", () => {
  assert.deepEqual(errorsOf(null), ["manifest must be an object"]);
  assert.deepEqual(errorsOf([]), ["manifest must be an object"]);
  assert.ok(errorsOf({ ...good(), schema: 2 }).includes("schema must be 1"));
});

test("refuses unknown fields at every level", () => {
  assert.ok(errorsOf({ ...good(), extra: 1 }).some((e) => e.includes('unknown field "extra"')));
  const m = good();
  (m.pages[0] as Record<string, unknown>).script = "x";
  assert.ok(errorsOf(m).some((e) => e.startsWith("pages[0]: unknown field")));
});

test("refuses bad ids, names and permissions", () => {
  const e = errorsOf({ ...good(), id: "Bad Id", name: "", permission: "root" });
  assert.equal(e.length, 3);
});

test("refuses paths that leave the app folder", () => {
  for (const entry of ["../x.html", "/etc/x", "C:/x.html", "a\\b.html", "a//b", "./a"]) {
    const m = good();
    m.pages[0]!.entry = entry;
    assert.ok(errorsOf(m).some((e) => e.startsWith("pages[0]: entry")), entry);
  }
});

test("a tool may not ask for more than the app", () => {
  const m = good();
  m.tools[0]!.permission = "network";
  assert.ok(errorsOf(m).some((e) => e.includes('above the app\'s "files"')));
});

test("refuses duplicates, bad versions and bad hashes", () => {
  const m = good();
  m.pages.push({ ...m.pages[0]! });
  m.artifacts[0]!.version = 0;
  m.artifacts[0]!.sha256 = "XYZ";
  const e = errorsOf(m);
  assert.ok(e.some((s) => s.includes("duplicate id")));
  assert.ok(e.some((s) => s.includes("version")));
  assert.ok(e.some((s) => s.includes("sha256")));
});

test("refuses too many items and non-list fields", () => {
  const m = { ...good(), pages: Array.from({ length: 21 }, (_, i) => ({ id: `p${i}`, title: "P", entry: `p${i}.html` })) };
  assert.ok(errorsOf(m).includes("pages: at most 20"));
  assert.ok(errorsOf({ ...good(), tools: "x" }).includes("tools must be a list"));
});

test("hotkeys and autostart", () => {
  assert.ok(isMiniAppHotkey("Ctrl+K"));
  assert.ok(isMiniAppHotkey("Ctrl+Alt+Shift+Meta+F12"));
  assert.equal(isMiniAppHotkey("K"), false);
  assert.equal(isMiniAppHotkey("Shift+Ctrl+K"), false);
  assert.equal(isMiniAppHotkey("Ctrl+Ctrl+K"), false);
  assert.equal(isMiniAppHotkey("Ctrl+F25"), false);
  assert.ok(errorsOf({ ...good(), hotkey: "Ctrl+" }).some((e) => e.startsWith("hotkey")));
  assert.ok(errorsOf({ ...good(), autostart: "yes" }).includes("autostart must be true or false"));
});

test("permission order", () => {
  assert.ok(miniAppPermissionWithin("sandboxed", "system"));
  assert.ok(miniAppPermissionWithin("files", "files"));
  assert.equal(miniAppPermissionWithin("system", "network"), false);
});

test("permission changes: a higher app tier, a new tool above sandboxed and a raised tool need approval", () => {
  const a = parseMiniAppManifest(good());
  assert.ok(a.ok);
  const same = parseMiniAppManifest({ ...good(), tools: [...good().tools, { name: "peek", description: "Reads", permission: "sandboxed" }] });
  assert.ok(same.ok);
  assert.deepEqual(miniAppPermissionChanges(a.manifest, same.manifest), []);
  const up = parseMiniAppManifest({
    ...good(),
    permission: "network",
    tools: [
      { name: "add_expense", description: "Adds one expense", permission: "files" },
      { name: "sync", description: "Sends", permission: "network" },
    ],
  });
  assert.ok(up.ok);
  assert.deepEqual(miniAppPermissionChanges(a.manifest, up.manifest), [
    { scope: "app", from: "files", to: "network" },
    { scope: "tool", name: "add_expense", from: "sandboxed", to: "files" },
    { scope: "tool", name: "sync", to: "network" },
  ]);
  // A lower tier never asks again.
  assert.deepEqual(miniAppPermissionChanges(up.manifest, a.manifest), []);
});

test("page CSP is offline: no network, no default sources", () => {
  assert.match(MINI_APP_PAGE_CSP, /default-src 'none'/);
  assert.match(MINI_APP_PAGE_CSP, /connect-src 'none'/);
  assert.doesNotMatch(MINI_APP_PAGE_CSP, /https?:/);
  assert.ok(isMiniAppRelPath("pages/main.html"));
  assert.equal(isMiniAppRelPath("../x.html"), false);
  assert.equal(isMiniAppRelPath("C:/x.html"), false);
});
