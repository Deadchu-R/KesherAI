import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTO_DESIGN_LIMITS, SEVERAL_SCREENS, autoDesignKey, changedScreens, planAutoDesign, pruneAutoDesignKeys, uiFileOf } from "./design-auto.js";

test("screen detector: pages, components and CSS under apps/web/src are screens", () => {
  assert.deepEqual(uiFileOf("apps/web/src/pages/DesignsTab.tsx"), { path: "apps/web/src/pages/DesignsTab.tsx", screen: "DesignsTab", kind: "page" });
  assert.deepEqual(uiFileOf("apps/web/src/settings/AutoModelSection.tsx")?.kind, "component");
  assert.deepEqual(uiFileOf("./apps/web/src/styles.css"), { path: "apps/web/src/styles.css", screen: "styles.css", kind: "styles" });
});

test("screen detector: behind-the-scenes changes are not screens", () => {
  for (const p of [
    "apps/web/src/chat/gate-view.ts", // logic
    "apps/web/src/chat/gate-view.test.ts",
    "apps/web/src/ArtifactPanel.test.tsx",
    "apps/web/src/hooks/Thing.tsx",
    "apps/web/src/useAgentBar.tsx", // a hook
    "apps/web/src/api.ts",
    "packages/core/src/inbox-runner.ts", // server
    "apps/desktop/src/main.tsx",
    "apps/web/src/../../../etc/x.tsx",
    "tools/design/scenarios/x.json",
  ]) assert.equal(uiFileOf(p), undefined, p);
});

test("changed screens: grouped by screen, busiest first, unchanged files skipped", () => {
  const s = changedScreens([
    { path: "apps/web/src/pages/Day.tsx", added: 3, removed: 1 },
    { path: "apps/web/src/flights.css", added: 40, removed: 2 },
    { path: "apps/web/src/chat/clock-text.ts", added: 10, removed: 0 },
    { path: "apps/web/src/AppBar.tsx", added: 0, removed: 0 },
  ]);
  assert.deepEqual(s.map((x) => [x.screen, x.lines]), [["flights.css", 42], ["Day", 4]]);
  assert.deepEqual(changedScreens(["apps/web/src/chat/clock-text.ts", "packages/core/src/x.ts"]), []);
});

test("changed screens: past the cap the rest fold into one shared entry", () => {
  const files = Array.from({ length: 9 }, (_, i) => ({ path: `apps/web/src/Screen${i}.tsx`, added: 10 - i, removed: 0 }));
  const s = changedScreens(files);
  assert.equal(s.length, AUTO_DESIGN_LIMITS.screensPerChange);
  const last = s.at(-1)!;
  assert.equal(last.key, SEVERAL_SCREENS);
  assert.equal(last.files.length, 9 - (AUTO_DESIGN_LIMITS.screensPerChange - 1));
});

test("plan: one design task per screen, with files, branch, commit and what changed", () => {
  const plan = planAutoDesign({
    files: ["apps/web/src/pages/DesignsTab.tsx", "apps/web/src/designs.css", "apps/web/src/pages/DesignsTab.test.ts"],
    source: { taskId: "r-20261203-02", branch: "ag/r-20261203-02", sha: "abcdef0123456", what: "Designs tab: a filter row" },
    day: "2026-12-03",
    seen: {},
  });
  assert.deepEqual(plan.map((p) => p.key), ["2026-12-03|designs.css", "2026-12-03|designstab"]);
  const p = plan.find((x) => x.screen === "DesignsTab")!;
  assert.equal(p.title, "עיצוב: DesignsTab");
  assert.match(p.goal, /Design the screen "DesignsTab"/);
  assert.match(p.goal, /inbox task r-20261203-02, branch ag\/r-20261203-02, commit abcdef0/);
  assert.match(p.goal, /Changed files: apps\/web\/src\/pages\/DesignsTab\.tsx\./);
  assert.match(p.goal, /Designs tab: a filter row/);
});

test("dedupe: a screen gets one task a day; the next day it gets a new one", () => {
  const files = ["apps/web/src/pages/Day.tsx"];
  const source = { sha: "1234567", what: "x" };
  const first = planAutoDesign({ files, source, day: "2026-12-03", seen: {} });
  assert.equal(first.length, 1);
  const seen = { [first[0]!.key]: "d-1" };
  assert.deepEqual(planAutoDesign({ files, source, day: "2026-12-03", seen }), []);
  assert.equal(planAutoDesign({ files, source, day: "2026-12-04", seen }).length, 1);
  assert.match(first[0]!.goal, /a commit on main, commit 1234567/);
});

test("dedupe keys older than a week are dropped", () => {
  const keys = { [autoDesignKey("2026-11-20", "day")]: "a", [autoDesignKey("2026-11-27", "day")]: "b", [autoDesignKey("2026-12-03", "x")]: "c", "junk": "d" };
  assert.deepEqual(Object.values(pruneAutoDesignKeys(keys, "2026-12-03")), ["b", "c"]);
});
