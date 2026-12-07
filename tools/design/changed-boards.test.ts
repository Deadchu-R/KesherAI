import { test } from "node:test";
import assert from "node:assert/strict";
import { changedBoardsInFile, importSpecifiers, pageOfRoute, resolveImport, routeRules, selectBoards, toPosix, webMap } from "./changed-boards.js";

const file = (boards: object[], extra: object = {}) => JSON.stringify({ group: "ג · G", ...extra, boards }, null, 1);
const A = { id: "A", title: "א", route: "#/logs" };
const B = { id: "B", title: "ב", route: "#/settings?tab=x" };

test("a scenario file: only the boards that changed or are new; shared parts change the whole file", () => {
  assert.deepEqual(changedBoardsInFile(file([A, B]), file([A, { ...B, title: "חדש" }])), { ids: ["B"], all: false });
  assert.deepEqual(changedBoardsInFile(file([A]), file([A, B])).ids, ["B"]);
  assert.deepEqual(changedBoardsInFile(undefined, file([A, B])), { ids: ["A", "B"], all: true });
  assert.deepEqual(changedBoardsInFile(file([A, B], { mocks: [1] }), file([A, B], { mocks: [2] })), { ids: ["A", "B"], all: true });
  // Only the category name changed: the pictures stay, the page is rebuilt anyway.
  assert.deepEqual(changedBoardsInFile(file([A, B]), file([A, B], { group: "אחר · Other" })), { ids: [], all: false });
  assert.deepEqual(changedBoardsInFile(file([A, B]), undefined), { ids: [], all: false });
  assert.equal(changedBoardsInFile(file([A]), "{ broken").all, true);
});

test("imports are found and resolved with forward slashes", () => {
  const src = `import { X } from "./X";\nimport "./styles.css";\nexport { Y } from "../y.js";\nconst Z = lazy(() => import("./pages/Z"));\nimport React from "react";`;
  assert.deepEqual(importSpecifiers(src).sort(), ["../y.js", "./X", "./pages/Z", "./styles.css", "react"].sort());
  const has = (p: string) => ["apps/web/src/X.tsx", "apps/web/y.ts", "apps/web/src/pages/Z/index.ts"].includes(p);
  assert.equal(resolveImport("apps/web/src/App.tsx", "./X", has), "apps/web/src/X.tsx");
  assert.equal(resolveImport("apps/web/src/App.tsx", "../y.js", has), "apps/web/y.ts");
  assert.equal(resolveImport("apps/web/src/App.tsx", "./pages/Z", has), "apps/web/src/pages/Z/index.ts");
  assert.equal(resolveImport("apps/web/src/App.tsx", "react", has), undefined);
  assert.equal(toPosix("apps\\web\\src\\X.tsx"), "apps/web/src/X.tsx");
});

const APP = `import { LogsPage } from "./pages/LogsPage";
import { Sidebar } from "./Sidebar";
import { usePending } from "./pages/WatchPage";
const SettingsPage = lazy(() => import("./pages/Settings").then((m) => ({ default: m.SettingsPage })));
function Home() { return null; }
export function App() {
  let page;
  if (hash.startsWith("#/c/")) {
    page = <ConversationPage id={x} />;
  }
  else if (hash === "#/logs" || hash.startsWith("#/logs?")) page = <LogsPage />;
  else if (hash.startsWith("#/settings")) page = <SettingsPage />;
  else if (hash.split("?")[0] === "#/watch") page = <WatchPage />;
  else page = <Home />;
  if (hash === "#/dictate") return <Suspense fallback={null}><Dictate /></Suspense>;
  return <div><ApprovalsPill hidden={hash === "#/inbox"} /></div>;
}`;

test("routes come from App.tsx in order, with the fallback page; a badge reading the hash is no page", () => {
  const { rules, fallback } = routeRules(APP);
  assert.equal(fallback, "Home");
  assert.deepEqual(rules.map((r) => `${r.test} ${r.value} ${r.component}`), [
    "prefix #/c/ ConversationPage", "eq #/logs LogsPage", "prefix #/logs? LogsPage", "prefix #/settings SettingsPage", "path #/watch WatchPage", "eq #/dictate Dictate",
  ]);
  assert.equal(pageOfRoute("#/settings?tab=x", rules, fallback), "SettingsPage");
  assert.equal(pageOfRoute("#/watch?x=1", rules, fallback), "WatchPage");
  assert.equal(pageOfRoute("#/inbox", rules, fallback), "Home");
});

function sampleWeb() {
  return webMap(new Map([
    ["apps/web/src/main.tsx", `import { App } from "./App";\nimport "./styles.css";`],
    ["apps/web/src/App.tsx", APP],
    ["apps/web/src/styles.css", ""],
    ["apps/web/src/Sidebar.tsx", `import { tokens } from "./tokens";`],
    ["apps/web/src/tokens.ts", ""],
    ["apps/web/src/pages/LogsPage.tsx", `import { LogRow } from "../LogRow";\nimport "./logs.css";`],
    ["apps/web/src/pages/logs.css", ""],
    ["apps/web/src/LogRow.tsx", ""],
    ["apps/web/src/pages/Settings.tsx", `import { LogRow } from "../LogRow";`],
    ["apps/web/src/pages/WatchPage.tsx", ""],
  ]));
}

const scenarios = new Map<string, { before?: string; now?: string }>([
  ["a.json", { now: file([A, B, { id: "C", title: "ג", route: "#/logs?x=1" }, { id: "H", title: "בית", route: "#/" }]) }],
  ["hub.json", { now: file([{ id: "HubT", title: "x", route: "#tasks" }], { target: "hub" }) }],
  ["p.json", { now: file([{ id: "Plug", title: "x", route: "#/p/notes" }]) }],
]);

test("a file only one page uses changes that page's boards (and those whose page is in the shell)", () => {
  const web = sampleWeb();
  assert.ok(web.shell.has("apps/web/src/tokens.ts") && web.shell.has("apps/web/src/pages/WatchPage.tsx"), "App's non-page imports are the shell");
  assert.ok(!web.shell.has("apps/web/src/pages/LogsPage.tsx"));
  const s = selectBoards({ changed: ["apps/web/src/pages/logs.css"], scenarios, web });
  assert.equal(s.full, false);
  // H opens Home (inside App.tsx) and Plug has no rule (so Home too): any web change may move them.
  assert.deepEqual(s.ids, ["A", "C", "H", "Plug"]);
  // Used by two pages: both pages' boards.
  assert.deepEqual(selectBoards({ changed: ["apps/web/src/LogRow.tsx"], scenarios, web }).ids, ["A", "B", "C", "H", "Plug"]);
});

test("shared files, the renderer and unknown web files render everything; tests and other files nothing", () => {
  const web = sampleWeb();
  for (const p of ["apps/web/src/styles.css", "apps/web/src/tokens.ts", "apps/web/src/App.tsx", "apps/web/src/Unknown.tsx", "apps/web/vite.config.ts", "packages/core/src/design-render.ts", "packages/shared/src/types.ts", "pnpm-lock.yaml"]) {
    assert.equal(selectBoards({ changed: [p], scenarios, web }).full, true, p);
  }
  // A Windows-style path is read the same way.
  assert.equal(selectBoards({ changed: ["apps\\web\\src\\styles.css"], scenarios, web }).full, true);
  const none = selectBoards({ changed: ["apps/web/src/LogRow.test.ts", "tools/design/site-html.ts", "docs/HANDOFF.md", "packages/core/src/routes/x.ts", "packages/core/src/design-render.test.ts", "packages/core/src/design-canvas-tool.ts"], scenarios, web });
  assert.deepEqual(none, { full: false, ids: [], reasons: [] });
  assert.equal(selectBoards({ changed: ["apps/web/src/x.ts"], scenarios }).full, true, "no web map: play safe");
});

test("hub, plugin and scenario changes pick their boards", () => {
  assert.deepEqual(selectBoards({ changed: ["apps/hub/public/app.js"], scenarios }).ids, ["HubT"]);
  assert.deepEqual(selectBoards({ changed: ["plugins/notes/ui/index.js"], scenarios }).ids, ["Plug"]);
  const sc = new Map(scenarios);
  sc.set("a.json", { before: file([A, B]), now: file([A, { ...B, title: "new" }, { id: "N", title: "n", route: "#/" }]) });
  assert.deepEqual(selectBoards({ changed: ["tools/design/scenarios/a.json"], scenarios: sc }).ids, ["B", "N"]);
  sc.set("a.json", { before: file([A]), now: "{" });
  assert.equal(selectBoards({ changed: ["tools/design/scenarios/a.json"], scenarios: sc }).full, true);
});
