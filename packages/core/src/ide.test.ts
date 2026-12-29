import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ideStyle, parseJsonc, vscodeThemeToMonaco } from "./ide.js";

test("ide: VS Code settings with comments and trailing commas", () => {
  const j = parseJsonc('{\n  // my font\n  "editor.fontFamily": "Fira Code, // not a comment",\n  /* size */ "editor.fontSize": 15,\n}') as Record<string, unknown>;
  assert.equal(j["editor.fontFamily"], "Fira Code, // not a comment");
  assert.equal(j["editor.fontSize"], 15);
});

test("ide: a VS Code theme (with its parent) as a Monaco theme", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ide-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "base.json"), JSON.stringify({ type: "dark", colors: { "editor.background": "#101010" }, tokenColors: [{ scope: "comment", settings: { foreground: "#6A9955", fontStyle: "italic" } }] }));
  writeFileSync(join(dir, "mine.json"), '{ "include": "./base.json", // parent\n "colors": { "editor.foreground": "#EEEEEE", "editor.background": "not a color" },\n "tokenColors": [ { "scope": ["keyword.control", "storage.type.class"], "settings": { "foreground": "#C586C0" } }, ], }');
  const th = await vscodeThemeToMonaco(join(dir, "mine.json"));
  assert.equal(th.base, "vs-dark");
  assert.equal(th.colors["editor.background"], "#101010");
  assert.equal(th.colors["editor.foreground"], "#EEEEEE");
  assert.deepEqual(th.rules.find((r) => r.token === "comment"), { token: "comment", foreground: "6A9955", fontStyle: "italic" });
  assert.equal(th.rules.find((r) => r.token === "keyword")?.foreground, "C586C0");
  assert.equal(th.rules.find((r) => r.token === "type")?.foreground, "C586C0");
});

test("ide: a theme's include never reads outside its extension; bad font styles are dropped", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ide-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(dir, "ext", "themes"), { recursive: true });
  writeFileSync(join(dir, "outside.json"), JSON.stringify({ colors: { "editor.background": "#ABCDEF" } }));
  writeFileSync(join(dir, "ext", "themes", "t.json"), JSON.stringify({ include: "../../outside.json", tokenColors: [{ scope: "comment", settings: { foreground: "#111111", fontStyle: "italic; color: red" } }] }));
  const th = await vscodeThemeToMonaco(join(dir, "ext", "themes", "t.json"));
  assert.equal(th.colors["editor.background"], undefined);
  assert.deepEqual(th.rules, [{ token: "comment", foreground: "111111" }]);
});

test("a VS Code fork whose built-in themes cannot be read gets VS Code's own default theme", async () => {
  const { VSCODE_DEFAULT_THEMES, VSCODE_DEFAULT_THEME_LABELS } = await import("./vscode-themes.js");
  const { mkdtemp, mkdir: mk, writeFile: wf, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(join(tmpdir(), "kesher-vt-"));
  try {
    await mk(join(dir, "themes"));
    for (const [n, t] of Object.entries(VSCODE_DEFAULT_THEMES)) await wf(join(dir, "themes", n), t);
    const m = await vscodeThemeToMonaco(join(dir, "themes", VSCODE_DEFAULT_THEME_LABELS["Default Dark Modern"]!));
    assert.equal(m.base, "vs-dark");
    assert.equal(m.colors["editor.background"]?.toUpperCase(), "#1F1F1F");
    assert.ok(m.rules.some((r) => r.token === "keyword"), "keyword colours from the include chain (Dark+ and Dark VS)");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("ide: a theme listed by an extension is read only from inside that extension", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ide-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { mkdirSync } = await import("node:fs");
  const extension = join(dir, ".vscode", "extensions", "example.theme");
  mkdirSync(join(extension, "themes"), { recursive: true });
  mkdirSync(join(dir, "config"));
  writeFileSync(join(dir, "config", "settings.json"), JSON.stringify({ "workbench.colorTheme": "Example" }));
  writeFileSync(join(dir, "outside.json"), JSON.stringify({ colors: { "editor.background": "#ABCDEF" } }));
  writeFileSync(join(extension, "themes", "own.json"), JSON.stringify({ colors: { "editor.background": "#123456" } }));
  const old = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  t.after(() => Object.assign(process.env, old));
  process.env.HOME = process.env.USERPROFILE = dir;
  const look = async (path: string) => {
    writeFileSync(join(extension, "package.json"), JSON.stringify({ contributes: { themes: [{ label: "Example", path }] } }));
    return (await ideStyle({ id: "vscode", name: "VS Code", exe: join(dir, "bin", "code"), config: join(dir, "config") })).theme?.colors["editor.background"];
  };
  assert.equal(await look("./themes/own.json"), "#123456");
  // The stock dark look instead.
  assert.notEqual(await look("../../../outside.json"), "#ABCDEF");
});
