/**
 * Pins what the computer's Home screen, side menu and ☰ menu do today, before the phone's design comes to the computer
 * (docs/design/desktop-redesign-home-nav.md): the entries, the user's own order, and the keys.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { register } from "node:module";
import { SHORTCUTS } from "@kesher/shared";

(globalThis as { React?: unknown }).React = React;
const store = new Map<string, string>();
const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
const style = Object.assign([] as string[], { setProperty: () => undefined, removeProperty: () => undefined });
const def = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
def("location", { hash: "#/", href: "http://localhost/", search: "", pathname: "/", host: "localhost", hostname: "localhost", origin: "http://localhost", protocol: "http:" });
def("localStorage", storage);
def("sessionStorage", storage);
def("window", globalThis);
def("navigator", { platform: "Win32", userAgent: "node", language: "en" });
def("matchMedia", () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
def("addEventListener", () => undefined);
def("removeEventListener", () => undefined);
def("dispatchEvent", () => true);
const classList = { contains: () => false, add: () => undefined, remove: () => undefined, toggle: () => false };
def("document", { documentElement: { dataset: {}, style, classList, setAttribute: () => undefined, removeAttribute: () => undefined }, body: { classList, style: {}, dataset: {} }, title: "KesherAI", activeElement: null, hidden: false, head: { append: () => undefined, appendChild: () => undefined }, createElement: () => ({ style: {}, setAttribute: () => undefined, remove: () => undefined }), getElementById: () => null, querySelector: () => null, addEventListener: () => undefined, removeEventListener: () => undefined });

const chat = (n: number) => ({ id: `c${n}`, title: `Chat number ${n}`, kind: "chat", updatedAt: "2026-12-01T00:00:00Z", createdAt: "2026-12-01T00:00:00Z" });
const answers: Record<string, unknown> = {
  "/api/projects": [{ id: "p1", name: "My project" }],
  "/api/conversations": [1, 2, 3, 4, 5, 6].map(chat),
};
def("fetch", async (url: string) => {
  const path = new URL(String(url), "http://localhost").pathname;
  return new Response(JSON.stringify(answers[path] ?? {}), { status: path in answers ? 200 : 404, headers: { "content-type": "application/json" } });
});
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return /[.]css([?]|$)/.test(u) ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);

const { setLocale } = await import("./i18n.js");
const { refreshLibrary } = await import("./library.js");
const { applyAppearance } = await import("./appearance.js");
const { setPinOrder, DEFAULT_PINS, NAV_GROUPS, Sidebar } = await import("./Sidebar.js");
const { showShortcuts } = await import("./SidebarShortcuts.js");
const { useAppMenu } = await import("./AppMenu.js");
const { SidebarEdit } = await import("./SidebarEdit.js");
const { App } = await import("./App.js");
setLocale("en");
await refreshLibrary();

const PINS = ["#/models", "#/images", "#/docs"];
setPinOrder(PINS);
showShortcuts([{ id: "s2", label: "Zeta shortcut", href: "https://example.com" }, { id: "s1", label: "Alpha shortcut", href: "#/runs" }]);

const render = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
/** Asserts that each needle is there, in this order. */
function inOrder(html: string, needles: string[]): void {
  let from = 0;
  for (const n of needles) {
    const at = html.indexOf(n, from);
    assert.ok(at >= 0, `missing or out of order: ${n}`);
    from = at + n.length;
  }
}
const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

function menu() {
  let got!: ReturnType<typeof useAppMenu>;
  render(createElement(function Probe() {
    got = useAppMenu();
    return null;
  }));
  return got;
}

test("the shared menu: main actions, then the pins and the shortcuts in the user's own order", () => {
  const m = menu();
  assert.deepEqual(m.main.map((e) => e.key), ["lead", "new-chat", "new-code", "all-tools"]);
  assert.deepEqual(m.main.map((e) => e.href), ["#/lead", "#/new", undefined, "#/apps"]);
  assert.deepEqual(m.pinned.map((e) => e.href), PINS);
  assert.deepEqual(m.shortcuts.map((e) => [e.label, e.external]), [["Zeta shortcut", true], ["Alpha shortcut", false]]);
});

test("the menu's groups and default pins", () => {
  assert.deepEqual(NAV_GROUPS.map((g) => g.id), ["create", "work", "assistant", "system"]);
  assert.deepEqual(DEFAULT_PINS, ["#/images", "#/docs", "#/knowledge", "#/models"]);
});

test("the side menu: actions, pins, search, shortcuts, projects, recent chats and the foot, in that order", () => {
  const html = render(createElement(Sidebar, { hash: "#/models", online: true, open: false, onLocale: () => undefined }));
  inOrder(html, [
    'class="sidebar-grip"', 'href="#/lead"', 'href="#/new"', 'href="#/apps"',
    'class="nav-pins"', 'href="#/models"', 'href="#/images"', 'href="#/docs"',
    'type="search"', "Zeta shortcut", "Alpha shortcut", "My project", "Chat number 1", "Chat number 6",
    'class="sidebar-foot"', 'aria-label="Edit the menu"', 'href="#/updates"', 'href="#/settings"',
  ]);
  // One "new" button, for the side that is open.
  assert.doesNotMatch(html, /href="#\/code"/);
  assert.match(html, /aria-label="Share My project"/);
  assert.match(html, /aria-label="New project"/);
  assert.match(html, /href="#\/models"[^>]*aria-current="page"/);
  const code = render(createElement(Sidebar, { hash: "#/code", online: true, open: true, onLocale: () => undefined }));
  assert.match(code, /class="sidebar open"/);
  inOrder(code, ['href="#/lead"', 'href="#/code"', 'href="#/apps"']);
  assert.doesNotMatch(code, /class="nav-link new-chat" href="#\/"/);
});

test("Edit the menu: pins and shortcuts in order, with up, down, hide, add and back to the default", () => {
  const html = render(createElement(SidebarEdit, { onDone: () => undefined }));
  inOrder(html, ['data-edit-id="#/models"', 'data-edit-id="#/images"', 'data-edit-id="#/docs"', 'data-edit-id="s2"', 'data-edit-id="s1"', "Back to the default"]);
  for (const what of [/: up"/, /: down"/, /: Hide"/, /: Remove"/, /: edit"/, />Done</, /Describe to the AI/, /aria-label="Add: /]) assert.match(html, what);
});

const homeHtml = () => render(createElement(App)).split('<div class="home">')[1]!;

test("Home: greeting, message box and ideas; recent chats and pinned tools are not on the default screen", () => {
  applyAppearance({});
  const home = homeHtml();
  inOrder(home, ['class="greeting"', "composer home-composer", "<textarea", 'class="ideas"']);
  assert.doesNotMatch(home, /class="home-recent"|class="home-pins/);
  assert.match(home, /aria-pressed="false"[^>]*>👻/);
});

test("Home: added recent chats (five) and pinned tools come after, in the user's order", () => {
  applyAppearance({ homeShow: ["recent", "pins"] });
  let home = homeHtml();
  inOrder(home, ['class="ideas"', 'class="home-recent"', "Chat number 1", "Chat number 5", 'class="home-pins', 'href="#/models"', 'href="#/images"', 'href="#/docs"']);
  assert.doesNotMatch(home.slice(0, home.indexOf('class="home-pins')), /Chat number 6/);
  // An order saved before they were opt-in keeps them, and a hidden section is left out.
  applyAppearance({ homeOrder: ["pins", "recent", "ideas"] });
  home = homeHtml();
  inOrder(home, ['class="home-pins', 'class="home-recent"']);
  applyAppearance({ homeOrder: ["recent", "ideas", "pins"], homeHide: ["ideas"] });
  home = homeHtml();
  inOrder(home, ['class="home-recent"', 'class="home-pins']);
  assert.doesNotMatch(home, /class="ideas"/);
  applyAppearance({});
});

// The keys are handled inside effects and event props, which a static render does not run: pinned in the source.
test("the keys of Home, the side menu and the tabs stay", () => {
  assert.match(source("./Composer.tsx"), /e\.key === "Enter" && !e\.shiftKey/);
  assert.match(source("./Home.tsx"), /autoFocus=\{fresh \|\| !matchMedia\("\(pointer: coarse\)"\)\.matches\}/);
  assert.match(source("./Sidebar.tsx"), /e\.key === "Escape" && setQ\(""\)/);
  assert.match(source("./Sidebar.tsx"), /e\.key === "Home"\) return save\(null\)/);
  assert.match(source("./Sidebar.tsx"), /e\.key === "ArrowRight" \? 16 : e\.key === "ArrowLeft" \? -16/);
  assert.match(source("./PageTabs.tsx"), /e\.ctrlKey && e\.key === "Tab"/);
  assert.match(source("./PageTabs.tsx"), /\/\^\[1-9\]\$\/\.test\(e\.key\)/);
  assert.match(source("./CommandPalette.tsx"), /isShortcut\(e, "palette"\)/);
});

test("the top bar keeps its menu, sidebar toggle, back, forward, home and search buttons", () => {
  const html = render(createElement(App));
  inOrder(html, ['aria-label="Menu"', 'data-pad="≡"', 'data-pad="B"', 'aria-label="Forward"', "appbar-home", 'class="bar-seg"', 'data-pad="Y"']);
});

test("the default keyboard shortcuts stay (Settings → Keyboard can change them)", () => {
  assert.deepEqual(SHORTCUTS.map((s) => [s.id, s.key]), [["palette", "Ctrl+K"], ["closePanes", "Ctrl+\\"], ["textHelper", "Ctrl+Alt+K"], ["screenLens", "Ctrl+Alt+L"], ["dictate", "Ctrl+Alt+D"], ["gameHelper", "Ctrl+Alt+G"], ["stopComputer", "Ctrl+Alt+Escape"]]);
});
