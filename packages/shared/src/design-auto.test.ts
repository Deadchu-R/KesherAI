import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTO_DESIGN_LIMITS, SEVERAL_SCREENS, autoDesignKey, changedScreens, designScreenKey, designTaskKey, findOpenDesignProposal, findOpenDesignTask, mergeDesignGoal, planAutoDesign, planDesignDedupe, pruneAutoDesignKeys, uiFileOf, type DesignDupTask } from "./design-auto.js";
import { designTaskGoal } from "./design-tab.js";

test("screen detector: pages, components and CSS under apps/web/src are screens", () => {
  assert.deepEqual(uiFileOf("apps/web/src/pages/DesignsTab.tsx"), { path: "apps/web/src/pages/DesignsTab.tsx", screen: "DesignsTab", kind: "page" });
  assert.deepEqual(uiFileOf("apps/web/src/settings/AutoModelSection.tsx")?.kind, "component");
  assert.deepEqual(uiFileOf("./apps/web/src/flights.css"), { path: "apps/web/src/flights.css", screen: "flights.css", kind: "styles" });
});

test("screen key: one key however the screen is written", () => {
  for (const s of ["HealthPage", "Health page", "health-page.css", "apps/web/src/pages/HealthPage.tsx", "Health", " HEALTH_PAGE "]) assert.equal(designScreenKey(s), "health", s);
  assert.equal(designScreenKey("RunsPage"), designScreenKey("runs-page.css"));
  assert.equal(designScreenKey("PersonasPage"), designScreenKey("Personas"));
  // A sheet named apart from its screen is mapped to it.
  assert.equal(designScreenKey("gemini-batch.css"), designScreenKey("CopyNextForGemini"));
  // "Page" alone stays a name; other words stay apart.
  assert.equal(designScreenKey("Page"), "page");
  assert.notEqual(designScreenKey("DesignsTab"), designScreenKey("Designs"));
});

test("screen key: app-wide files are no screen", () => {
  for (const s of ["main", "App", "main.tsx", "apps/web/src/App.tsx", "styles.css", "a11y.css", "container.css", "index.css", ""]) assert.equal(designScreenKey(s), "", s);
  for (const p of ["apps/web/src/main.tsx", "apps/web/src/App.tsx", "apps/web/src/styles.css", "apps/web/src/a11y.css", "apps/web/src/container.css"]) assert.equal(uiFileOf(p), undefined, p);
});

test("changed screens: a page and its sheet are one screen, named by the page", () => {
  const s = changedScreens(["apps/web/src/runs-page.css", "apps/web/src/pages/RunsPage.tsx", "apps/web/src/gemini-batch.css", "apps/web/src/pages/CopyNextForGemini.tsx"]);
  assert.deepEqual(s.map((x) => [x.key, x.screen, x.files.length]), [["copynextforgemini", "CopyNextForGemini", 2], ["runs", "RunsPage", 2]]);
});

const task = (id: string, screen: string, status = "waiting", extra: Partial<DesignDupTask> = {}): DesignDupTask => ({
  id,
  title: `עיצוב: ${screen}`,
  goal: designTaskGoal({ screen, change: `change of ${id}`, refs: "" }),
  status,
  kind: "design",
  ...extra,
});

test("task key: from the goal's screen line, else from the title", () => {
  assert.equal(designTaskKey(task("a", "HealthPage")), "health");
  assert.equal(designTaskKey({ title: "Design: Runs page", goal: "Make it calmer." }), "runs");
  assert.equal(designTaskKey({ title: "עיצוב: main", goal: "x" }), "");
});

test("guard: an open, not started design task of the same screen is found; running, ended and other kinds are not", () => {
  const tasks = [task("r1", "Health", "running"), task("r2", "Health", "done"), { ...task("r3", "Health"), kind: "code" }, task("r4", "HealthPage", "deferred-quota"), task("r5", "health-page.css")];
  assert.equal(findOpenDesignTask(tasks, "health")?.id, "r4");
  assert.equal(findOpenDesignTask([task("r1", "Health", "running")], "health"), undefined);
  assert.equal(findOpenDesignTask(tasks, ""), undefined);
});

test("guard: a proposal that waits for review blocks a task for its screen", () => {
  const props = [{ id: "p1", screen: "Health", state: "published" }, { id: "p2", screen: "HealthPage", state: "new" }, { id: "p3", screen: "Runs", state: "changes" }];
  assert.equal(findOpenDesignProposal(props, "health")?.id, "p2");
  assert.equal(findOpenDesignProposal(props, "runs")?.id, "p3");
  assert.equal(findOpenDesignProposal(props, "personas"), undefined);
});

test("merge: a change is added once, with its commit; the goal stays within 6000 characters", () => {
  const base = task("a", "Health").goal;
  const next = designTaskGoal({ screen: "HealthPage", change: "A new status row.", refs: "" });
  const once = mergeDesignGoal(base, next, "abcdef0123");
  assert.match(once, /Also changed since \(commit abcdef0\): A new status row\.$/);
  assert.equal(mergeDesignGoal(once, next, "abcdef0123"), once);
  assert.equal(mergeDesignGoal(once, designTaskGoal({ screen: "Health", change: "Other words.", refs: "" }), "1234567999"), `${once}\n\nAlso changed since (commit 1234567): Other words.`);
  assert.equal(mergeDesignGoal("g".repeat(5990), next), "g".repeat(5990));
  assert.ok(mergeDesignGoal("g".repeat(5000), designTaskGoal({ screen: "x", change: "y".repeat(1500), refs: "" })).length <= 6000);
});

test("cleanup: duplicates fold into the oldest open task; running, started, leased and ended ones stay; idempotent", () => {
  const tasks = [
    task("d1", "Health", "running"),
    task("d2", "HealthPage"),
    task("d3", "Health", "queued"),
    task("d4", "health-page.css", "waiting", { startedAt: 1 }),
    task("d5", "Health", "waiting", { chat: { tries: 0 } }),
    task("d6", "Health", "done"),
    task("d7", "Runs"),
    task("d8", "runs-page.css"),
    task("d9", "Personas"),
  ];
  const { folds, goals } = planDesignDedupe(tasks);
  assert.deepEqual(folds, [{ id: "d3", into: "d2" }, { id: "d8", into: "d7" }]);
  assert.match(goals.get("d2")!, /change of d2[\s\S]*Also changed since: change of d3/);
  // Run again on its own result: nothing more.
  const after = tasks.map((t) => (folds.some((f) => f.id === t.id) ? { ...t, status: "skipped" } : { ...t, goal: goals.get(t.id) ?? t.goal }));
  assert.deepEqual(planDesignDedupe(after).folds, []);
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
  assert.deepEqual(plan.map((p) => p.key), ["2026-12-03|designs", "2026-12-03|designstab"]);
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
