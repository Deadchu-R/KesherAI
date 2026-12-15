import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PC_ONLY_ON_PHONE, SETTINGS_SECTIONS, pageFromResult, pageLinkItem, pageTitle, parsePageRef, phoneDecision } from "./page-surface.js";
import { BUILT_IN, buildSurfaces, findSurface, itemFromResult, loadSurfaceReaders } from "./surfaces.js";

// The readers (what each tool step made) load on first use in the app; load them before the tests read results.
await loadSurfaceReaders();

test("only a Study page, one canvas, a plugin page or a plugin panel is an address; queries and other routes are not", () => {
  assert.deepEqual(parsePageRef("#/study"), { kind: "study", ref: "#/study" });
  assert.equal(parsePageRef("#/study/c1/l/lec2")?.kind, "study");
  assert.equal(parsePageRef("#/canvas/abc-1")?.kind, "canvas");
  assert.equal(parsePageRef("#/canvas"), undefined, "the list of canvases is not one board");
  assert.equal(parsePageRef("#/p/image-editor/editor")?.kind, "plugin-page");
  assert.equal(parsePageRef("#/p/image-editor/editor?c=1&f=../x"), undefined, "a link cannot hand a page a file");
  assert.equal(parsePageRef("#/panel/example-notes/summary")?.kind, "plugin-panel");
  assert.equal(parsePageRef("#/nope"), undefined);
  assert.equal(parsePageRef("#/study/../../x"), undefined);
});

test("a result that opens or names such a page opens the page surface; reads and failures do not", () => {
  const list = buildSurfaces(BUILT_IN, { parts: [], pluginPages: [] });
  assert.deepEqual(itemFromResult(list, "open_in_chat", true, "Opened in the chat: #/study/c1\nThe user sees it in the side panel."), { surface: "page", kind: "study", id: "#/study/c1" });
  assert.equal(itemFromResult(list, "canvas", true, "Added. The user sees it at #/canvas/cv-9 (it is drawn as soon as the canvas is open).")?.kind, "canvas");
  assert.equal(itemFromResult(list, "open_in_chat", false, "Opened in the chat: #/study/c1"), undefined);
  assert.equal(pageFromResult("canvas", true, "Added. The user sees it on the canvas."), undefined);
  // A page the model only mentions (no "sees it at" / "Opened in the chat") does not become a card.
  assert.equal(pageFromResult("web_fetch", true, "see #/study/c1 for more"), undefined);
  // The document surfaces still win for their own addresses.
  assert.equal(itemFromResult(list, "open_in_chat", true, "Opened in the chat: #/docs/d1")?.surface, "doc");
});

test("the page surface is registered with a lazy card and panel, and works on the phone", () => {
  const page = findSurface("page");
  assert.ok(page && BUILT_IN.includes(page) && page.card && page.phone === "edit");
  assert.equal(pageTitle("study", "#/study", "he"), "לימוד");
  assert.equal(pageTitle("plugin-page", "#/p/a/b", "en"), "a / b");
});

test("the read-only app pages open as they are; one with a sub-path or an editing page does not", () => {
  assert.deepEqual(parsePageRef("#/usage"), { kind: "app", ref: "#/usage" });
  assert.equal(parsePageRef("#/logs/x"), undefined);
  assert.equal(parsePageRef("#/settings/nope"), undefined);
  assert.equal(pageTitle("app", "#/usage", "he"), "שימוש");
  assert.equal(pageFromResult("open_in_chat", true, "Opened in the chat: #/health")?.kind, "app");
  // The task inbox with the dispatcher opens in the chat too (every page also lives in the chat).
  assert.deepEqual(parsePageRef("#/task-inbox"), { kind: "app", ref: "#/task-inbox" });
  assert.equal(pageTitle("app", "#/task-inbox", "en"), "Task inbox");
  assert.equal(parsePageRef("#/task-inbox/r-1"), undefined);
});

test("the Runs page opens in the chat as an app page (#/runs); a run's own address stays a full page", () => {
  assert.deepEqual(parsePageRef("#/runs"), { kind: "app", ref: "#/runs" });
  assert.equal(pageTitle("app", "#/runs", "he"), "ריצות");
  assert.equal(pageTitle("app", "#/runs", "en"), "Runs");
  assert.equal(parsePageRef("#/runs/abc"), undefined);
  assert.equal(pageFromResult("open_in_chat", true, "Opened in the chat: #/runs")?.id, "#/runs");
});

// Group 1: tasks, self-work, scheduled, archived chats, chat reports and the day view open in the chat as their pages.
  const GROUP_1_PAGES: Array<[string, string, string]> = [
    ["tasks", "משימות", "Tasks"], ["self-work", "עבודה עצמית", "Self-work"], ["scheduled", "מתוזמנים", "Scheduled"],
    ["archived", "ארכיון", "Archived"], ["chat-reports", "דוחות צ'אט", "Chat reports"], ["day", "יום", "Day"],
  ];

  for (const [route, he, en] of GROUP_1_PAGES) {
    test(`#/${route} opens in the chat as an app page, named in both languages; a sub-path or a query does not`, () => {
      assert.deepEqual(parsePageRef(`#/${route}`), { kind: "app", ref: `#/${route}` });
      assert.equal(pageTitle("app", `#/${route}`, "he"), he);
      assert.equal(pageTitle("app", `#/${route}`, "en"), en);
      assert.equal(parsePageRef(`#/${route}/x`), undefined);
      assert.equal(parsePageRef(`#/${route}?ask=1`), undefined);
      assert.equal(pageFromResult("open_in_chat", true, `Opened in the chat: #/${route}`)?.id, `#/${route}`);
      assert.equal(pageFromResult("web_fetch", true, `see #/${route}`), undefined);
    });
  }

  // Groups 3 and 4: editable lists and the tools with their own editing open in the chat as their pages.
  const LIST_AND_TOOL_PAGES: Array<[string, string, string]> = [
    ["memory", "זיכרון", "Memory"], ["knowledge", "ידע", "Knowledge"], ["libraries", "ספריות", "Libraries"], ["personas", "פרסונות", "Personas"], ["prompts", "פרומפטים", "Prompts"],
    ["browser", "דפדפן", "Browser"], ["travel", "טיולים", "Travel"], ["translate", "תרגום", "Translate"], ["compare", "השוואה", "Compare"], ["pipelines", "צינורות", "Pipelines"], ["nodes", "צמתים", "Nodes"],
    ["batch", "תמונות באצווה", "Batch images"], ["bank", "בנק", "Bank"], ["lens", "עדשה", "Lens"], ["ideas", "רעיונות", "Ideas"], ["design", "עיצוב", "Design"],
  ];

for (const [route, he, en] of LIST_AND_TOOL_PAGES) {
  test(`#/${route} opens in the chat as an app page, named in both languages; a sub-path or a query does not`, () => {
    assert.deepEqual(parsePageRef(`#/${route}`), { kind: "app", ref: `#/${route}` });
    assert.equal(pageTitle("app", `#/${route}`, "he"), he);
    assert.equal(pageTitle("app", `#/${route}`, "en"), en);
    assert.equal(parsePageRef(`#/${route}/x`), undefined);
    assert.equal(parsePageRef(`#/${route}?ask=1`), undefined);
    assert.equal(pageFromResult("open_in_chat", true, `Opened in the chat: #/${route}`)?.id, `#/${route}`);
    assert.equal(pageFromResult("web_fetch", true, `see #/${route}`), undefined);
  });
}

// Groups 2 and 5: settings pages and the PC-only or platform pages.
const GROUP_2_AND_5_PAGES: Array<[string, string, string]> = [
  ["models", "מודלים", "Models"], ["parts", "חלקי KesherAI", "Parts"], ["connections", "חיבורים", "Connections"], ["plugins", "תוספים", "Plugins"],
  ["explore", "גילוי מחברים", "Explore connectors"],
  ["settings", "הגדרות", "Settings"], ["remote", "שלט מרחוק", "Remote"],
  ["games", "משחקים", "Games"], ["stremio", "Stremio", "Stremio"], ["unreal", "Unreal", "Unreal"], ["unity", "Unity", "Unity"], ["godot", "Godot", "Godot"],
  ["training", "אימון", "Training"], ["community", "קהילה", "Community"], ["apps", "אפליקציות", "Apps"], ["watch", "מסך חי", "Watch"], ["inbox", "תיבת התראות", "Inbox"],
];

for (const [route, he, en] of GROUP_2_AND_5_PAGES) {
  test(`#/${route} opens in the chat as an app page, named in both languages; a query or a stray sub-path does not`, () => {
    assert.deepEqual(parsePageRef(`#/${route}`), { kind: "app", ref: `#/${route}` });
    assert.equal(pageTitle("app", `#/${route}`, "he"), he);
    assert.equal(pageTitle("app", `#/${route}`, "en"), en);
    assert.equal(parsePageRef(`#/${route}/x/y`), undefined);
    assert.equal(parsePageRef(`#/${route}?ask=1`), undefined);
    assert.equal(pageFromResult("open_in_chat", true, `Opened in the chat: #/${route}`)?.id, `#/${route}`);
    assert.equal(pageFromResult("web_fetch", true, `see #/${route}`), undefined);
  });
}

test("Settings opens one known section in the chat; an unknown or deeper sub-route is refused", () => {
  assert.deepEqual(parsePageRef("#/settings/phone"), { kind: "app", ref: "#/settings/phone" });
  assert.equal(pageTitle("app", "#/settings/phone", "he"), "הגדרות");
  assert.equal(parsePageRef("#/settings/nope"), undefined);
  assert.equal(parsePageRef("#/settings/phone/x"), undefined);
  assert.equal(parsePageRef("#/settings/../models"), undefined);
  assert.equal(parsePageRef("#/models/phone"), undefined, "only Settings has sections");
  assert.equal(pageFromResult("open_in_chat", true, "Opened in the chat: #/settings/privacy")?.id, "#/settings/privacy");
});

test("the section list equals the categories in pages/Settings.tsx", () => {
  const src = readFileSync(new URL("./pages/Settings.tsx", import.meta.url), "utf8");
  const ids = [...src.matchAll(/^ {2}\{ id: "([a-z]+)", icon:/gm)].map((m) => m[1]);
  assert.deepEqual([...SETTINGS_SECTIONS].sort(), ids.sort());
});

test("over remote a PC-only page becomes the 'open on the PC' card; on the PC, and for pages that work over remote, it is the page", () => {
  for (const route of Object.keys(PC_ONLY_ON_PHONE)) {
    assert.equal(phoneDecision(`#/${route}`, true), "open-on-pc", route);
    assert.equal(phoneDecision(`#/${route}`, false), "page", route);
    assert.ok(PC_ONLY_ON_PHONE[route]!.he && PC_ONLY_ON_PHONE[route]!.en);
    assert.ok(parsePageRef(`#/${route}`), `${route} has a route`);
  }
  for (const route of ["stremio", "godot", "apps", "inbox", "settings", "models", "usage"]) assert.equal(phoneDecision(`#/${route}`, true), "page", route);
  assert.equal(phoneDecision("#/settings/phone", true), "page");
});

test("pageLinkItem: a link the model wrote to a KesherAI page opens in the panel only inside a chat", () => {
  assert.deepEqual(pageLinkItem("#/study/bio/l3", "#/c/c20"), { surface: "page", kind: "study", id: "#/study/bio/l3", convId: "c20" });
  assert.deepEqual(pageLinkItem("#/settings/phone?x=1", "#/c/c20?file=a.ts"), { surface: "page", kind: "app", id: "#/settings/phone", convId: "c20" });
  assert.equal(pageLinkItem("#/study/bio", "#/study"), undefined);
  assert.equal(pageLinkItem("https://example.com", "#/c/c20"), undefined);
  assert.equal(pageLinkItem("#/settings/nope", "#/c/c20"), undefined);
  assert.equal(pageLinkItem("#/c/other", "#/c/c20"), undefined);
});
