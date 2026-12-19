import assert from "node:assert/strict";
import { test } from "node:test";

/**
 * Size budget of every chat surface (scripts/measure-surfaces.mjs). Runs only when the web app was built
 * (`pnpm -s build`): it reads the vite manifest and fails when a surface is not its own lazy chunk (it sits in the
 * chat page's bundle) or its gzip size passes its budget. A new surface needs a line here: measure it with
 * `pnpm measure:surfaces`, then set the budget to about 1.3 times what it shows, rounded up to a whole KB.
 */

/**
 * Gzip budget in KB of what opening each surface loads beyond the chat page (about 1.3 x the 2026-11-28 measure).
 * 2026-11-30: code, blueprint, scenes, page and the travel and reader surfaces raised: their `*-surface.ts` logic left
 * the chat page (the registry split, surface-readers.ts), so it is now counted with the surface that loads it
 * (chat page 531.4 -> 516.7 KB gzip).
 */
const BUDGET_KB: Record<string, number> = {
  doc: 40.7, // 2026-12-07: measured 37.0 KB (37855 B), budget ~10% above
  sheet: 40.7, // 2026-12-07: measured 37.0 KB (37855 B), budget ~10% above
  deck: 40.7, // 2026-12-07: measured 37.0 KB (37855 B), budget ~10% above
  code: 9.3, // 2026-12-19: measured 8.5 KB: its CSS rules moved out of styles.css into CodePanel.page.css (unused first-paint CSS); 2026-12-07: measured 7.5 KB (7656 B), budget ~10% above
  image: 11.9, // 2026-12-19: its CSS rules moved out of styles.css into its own chunk (unused first-paint CSS);  2026-12-07: measured 9.6 KB (9879 B), budget ~10% above
  blueprint: 31.2, // 2026-12-07: measured 28.3 KB (28964 B), budget ~10% above; 2026-11-30: + BlueprintCanvas, which left the chat page (lazy Blueprint chat panel)
  model: 5,
  scenes: 8.5, // 2026-12-07: measured 7.7 KB (7860 B), budget ~10% above; 2026-11-29: live view pane (SceneLive.tsx + scene-live.ts) measured 5.3 KB
  video: 9.1, // 2026-12-07: measured 8.2 KB (8413 B), budget ~10% above
  sound: 9.1, // 2026-12-07: measured 8.2 KB (8413 B), budget ~10% above
  control: 19.7, // 2026-12-07: measured 17.9 KB (18330 B), budget ~10% above; 2026-11-30: + ControlLive and the browser panel, which left the chat page
  word: 43.6, // 2026-12-07: measured 39.6 KB (40555 B), budget ~10% above
  page: 9.3, // 2026-12-19: its CSS rules moved out of styles.css into its own chunk (unused first-paint CSS);  2026-12-14: measured 7.4 KB (7581 B), budget ~10% above (it had reached its 7.4 limit); 2026-12-07: measured 6.7 KB (6829 B); 3.7 KB measured 2026-11-29: the in-chat page map (about 60 settings, tool, list and app pages with Hebrew and English titles)
  flights: 19.2, // 2026-12-07: measured 17.4 KB (17789 B), budget ~10% above; 2026-11-29: +date grid (FlightGridView) measured 12.7 KB
  stays: 12.8, // 2026-12-07: measured 11.6 KB (11888 B), budget ~10% above; 2026-11-29: StaysSurface.tsx + stays-surface.ts + the shared travel-ui measured 5.7 KB
  "travel-best": 19.5, // 2026-12-12: 17.9 KB after TravelBest imports flights.css + flight-offers.css itself (its cards were unstyled in chat); was 17.5 on 15.9 KB. 2026-12-11: measured 15.9 KB on CI (Windows), budget ~10% above; was an estimate of 9 before the first build. The chat's best-option card + panel share TravelBest.tsx + travel-best.ts/css with the Travel page
  "travel-compare": 13.2, // 2026-12-07: measured 11.9 KB (12229 B), budget ~10% above; 2026-11-29: TravelCompare.tsx + travel-saved.ts measured 7.0 KB
  tours: 13.4, // 2026-12-07: measured 12.1 KB (12428 B), budget ~10% above; 2026-11-29: ToursSurface.tsx + tours-surface.ts measured 5.3 KB
  "research-reader": 10.5, // 2026-12-07: measured 10.0 KB after "Copy next" copies the rest of a split batch (next-part button); 2026-12-06: measured 9.9 KB (10137 B), at the edge: shave before the next addition; 2026-12-05: ResearchTab is lazy inside the panel (measured 9.7 KB; eager it was 33.5); 2026-11-30: + GeminiConnectorCard 5.2 KB; 2026-11-29: ResearchReaderSurface.tsx + GeminiReaderCard.tsx + research-reader-surface.ts measured 3.7 KB
  "fanout-trace": 3.3, // 2026-12-07: measured 2.9 KB (3006 B), budget ~10% above; 2026-12-06: FanoutTrace.tsx + fanout-surface.ts + css; not measured yet, set like engine-agent
  "engine-agent": 3.6, // 2026-12-07: measured 3.2 KB (3322 B), budget ~10% above; 2026-11-29: EngineAgentCard.tsx + engine-agent-surface.ts measured 2 KB
  "image-editor": 3.5, // 2026-12-19: measured 3.2 KB after the media panel's CSS moved out of styles.css
  "video-editor": 3.5, // 2026-12-19: measured 3.2 KB after the media panel's CSS moved out of styles.css
  "sound-editor": 3.5, // 2026-12-19: measured 3.2 KB after the media panel's CSS moved out of styles.css
  "model-editor": 3.5, // 2026-12-19: measured 3.2 KB after the media panel's CSS moved out of styles.css
  "engine-workspace": 17.9, // 2026-12-07: measured 16.2 KB (16588 B), budget ~10% above; 2026-12-06: measured 16.2 KB; 2026-12-04: EngineWorkspace + the inspector and source views as one in-chat panel
  "provider-usage": 10.3, // 2026-12-19: measured 9.3 KB: quota-failover (via dispatch-view) left the first paint when pages/LeadLive.tsx became lazy, so this surface now loads it itself; 2026-12-07: measured 8.0 KB (8173 B), budget ~10% above; 2026-12-04: Task inbox "Providers" tab as an in-chat card, measured 8 KB
  "game-dev-team": 5,
  "gemini-code": 5.8, // 2026-12-07: measured 5.2 KB (5325 B), budget ~10% above; 2026-12-06: measured 5.2 KB; 2026-12-04: Tasks > Gemini code in the chat (GeminiCodeTab.tsx + gemini-code-page.ts)
  "design-publish": 4.9, // 2026-12-19: its CSS rules moved out of styles.css into its own chunk (unused first-paint CSS);  2026-12-07: measured 3.6 KB (3728 B), budget ~10% above; 2026-12-06: measured 3.6 KB; 2026-12-04: read-only status card + panel (DesignPublishFolder.tsx, shared with the Designs tab)
  "design-canvas": 19.6, // 2026-12-08 (canvas v2: category sidebar, filters, all designs): measured 17.8 KB, budget ~10% above; before that measured 14.7 KB after the one board for every design (rows, category bar, canvas-math.js row layout/culling shared with the site), budget ~10% above; 2026-12-07: new, +thumbnails, skeletons and lazy full pictures (measured 12.4 KB before the speed fix, ~13 now) (DesignCanvas.tsx + its CSS; the zoom math is in @kesher/shared): estimate until `pnpm measure:surfaces` runs
  "gemini-batch": 11.8, // 2026-12-07: measured 10.7 KB after the mode choice (connector / link / full text), the Gem setup block and the size chips, budget ~10% above; 2026-12-06 (later): measured 8.1 KB (GeminiBatch 4.2 + GeminiBatchLimit 1.7 + gemini-batch-pick 1.4 + css 0.5) after ten-per-copy and labelled split copies; 2026-12-06: 7.1 KB after "Copy next for Gemini" grew gemini-batch-pick (priority picker); 2026-12-05: measured 6.3 KB (GeminiBatch.tsx + gemini-batch.css + gemini-batch-pick, card + panel in one chunk); GeminiBatchLimit lives in its own file so Settings/research-reader do not pull this chunk
  "remote-control": 22, // 2026-12-09: 20.8 KB with the Faster capture card (NativeCaptureSection); 2026-12-06: measured 16.9 KB after pull-window/follow-cursor; 2026-12-05: card + panel + RemotePage and the live viewer (RemoteViewer.tsx + remote-view.ts) in one chunk, measured 15.7 KB
  "plugin-sandbox": 4.1, // 2026-12-07: +signature pill, measured 3.7 KB; measured 2.8 KB (2878 B), budget ~10% above; 2026-12-05: card + panel share PluginSandbox.tsx (badge, setting, network switch); not measured yet, set like companion; measured 2.8 KB 2026-12-05
  "connector-compat": 3.2, // 2026-12-10: card + panel share ConnectorCompat.tsx (list, verdict pill, reasons, todo); not measured yet, set like plugin-sandbox
  "connector-tools": 5.5, // 2026-12-09: card + panel share ConnectorTools.tsx (area switches, preset, waiting calls, log); budget set from the first measure
  "watch-notify-test": 5, // 2026-12-11: + "Answered from your devices" list (device_answers_status), measured 4.4 KB; 2026-12-09: card + panel share WatchNotifyTest.tsx (button, 3 steps, poll); budget set from the measure below
  "notify-categories": 3.5, // 2026-12-07: measured 3.2 KB (3238 B), budget ~10% above; 2026-12-06: card + panel share PhoneCategories.tsx (9 switches, 4 states); measured 3.2 KB
  "plugin-updates": 2.6, // 2026-12-07: measured 2.3 KB (2382 B), budget ~10% above; 2026-12-06: card + panel share PluginUpdates.tsx (switch, interval, Check now); measured 2.3 KB
  "app-updates": 11.3, // 2026-12-08 (perf scan after 0.6.608): measured 10.2 KB once the Updates page (PartsUpdateBox, UpdateWaitList) left the first paint (first paint 391.4 -> 381.0 KB); 2026-12-07: measured 4.1 KB (4185 B), budget ~10% above; 2026-12-06: AppUpdatesSurface.tsx + the shared StatusSurfaceShell.tsx and status-surfaces-view.ts; measured 4.0 KB (4125 B, just over 4)
  autonomy: 5, // 2026-12-06: pages/AutonomySurface.tsx + PrRow.tsx + the shared shell; measured 4.5 KB (6.1 before PrRow left CodeTab.tsx)
  "limit-fallback": 4, // 2026-12-09: settings/LimitFallbackSurface.tsx + the shared row; not measured yet (guess)
  "light-jobs": 3.5, // 2026-12-11: settings/LightJobsSurface.tsx + LightJobsRow.tsx + the shared shell: estimate until `pnpm measure:surfaces` runs
  "autonomy-budget": 3.5, // 2026-12-10: settings/AutonomyBudgetSurface.tsx + AutonomyBudgetRow.tsx + the shared shell: estimate until `pnpm measure:surfaces` runs
  sites: 3.2, // 2026-12-11: settings/SitesSurface.tsx + SitesRows.tsx (shared with Settings › Sites) + sites-view.ts + the shared shell; measured 2.4 KB, budget ~1.3x
  "step-permissions": 4, // 2026-12-10: settings/StepPermissionsSurface.tsx + pages/StepTiers.tsx (approval card, tier chips, rules list) + the shared shell: estimate until `pnpm measure:surfaces` runs
  "task-sensitivity": 5, // 2026-12-10: measured 4.6 KB; 2026-12-10: pages/TaskSensitivitySurface.tsx + SensitivityChip.tsx + the shared shell: estimate until `pnpm measure:surfaces` runs
  "stuck-stop": 3.5, // 2026-12-10: settings/StuckStopSurface.tsx (card + panel around StuckStopRow) + the shared shell: estimate until `pnpm measure:surfaces` runs
  "stale-move": 5, // 2026-12-06: settings/StaleMoveSurface.tsx + the shared shell + the backup chain list; measured 4.5 KB
  "agent-board": 4.5, // 2026-12-09: pages/AgentBoardSurface.tsx + AgentBoard.tsx + agent-board-view + css, budget guessed (measure after a web build)
  "task-review": 5, // 2026-12-09: pages/ReviewSurface.tsx + ReviewPane.tsx + review-view + css, budget guessed (measure after a web build)
  dispatcher: 10.7, // 2026-12-07: measured 9.7 KB (9902 B), budget ~10% above; 2026-12-06: pages/DispatcherSurface.tsx + Dispatcher.tsx (bar, why?, its chat) + dispatch-view + css; measured 9.7 KB
  "computer-help": 3.5, // 2026-12-10: new (settings/ComputerHelp.tsx, card + panel + the Settings section, words only) + the shared shell: estimate until `pnpm measure:surfaces` runs
  "own-network": 4.4, // 2026-12-07: settings/OwnNetwork.tsx (card + panel + the Settings section, one form) + the shared shell; measured 4.0 KB, budget ~10% above
  "device-target": 4.5, // 2026-12-07: new (DeviceTarget.tsx card + panel, device-target-view.ts, the shared shell): estimate until `pnpm measure:surfaces` runs
  schedule: 8.5, // 2026-12-09 measured 8.1 (was an estimate of 6.5): new (settings/ScheduleSurface.tsx + WeeklyScheduleEditor.tsx + schedule-view.ts + css + the shared shell; the schedule maths is in @kesher/shared): estimate until `pnpm measure:surfaces` runs
  processor: 5, // 2026-12-07: new (ModelLifecycle.tsx, card + panel + the Processor card's section, + the shared shell): estimate until `pnpm measure:surfaces` runs
  logs: 7.6, // 2026-12-07: pages/LogsSurface.tsx + the shared shell + logs-view helpers + log-alert toggle + safe readers; measured 6.9 KB
  companion: 7.2, // 2026-12-19: measured 6.5 KB after its CSS moved out of styles.css; 2026-12-12: measured 6.1 KB after SecretField masks the extension key (r-20261201-162); 2026-12-10: measured 5.6 KB after the connection card (CompanionConnection); 2026-12-05 (later): measured 4.8 KB after the Companion chat + restored lines; 2026-12-05: card + panel share the Companion page (CompanionPage.tsx); not measured yet, set like provider-usage; measured 2.6 KB 2026-12-05
  "lead-status": 7.7, // 2026-12-19: measured 7.0 KB: pages/LeadLive.tsx (and dispatch-view, quota-failover) left the first paint (only LeadBadge.tsx stays there), so this surface now loads them itself; 2026-12-07: measured 0.9 KB (938 B), budget ~10% above; 2026-12-04: lead chat card + live panel (LeadSurface.tsx + LeadLive.tsx + lead-live.ts); not measured yet, set like provider-usage; measured 0.9 KB 2026-12-05
};
/**
 * Gzip budget in KB of the app's first paint (the entry's JS + CSS) and of the chat page (that plus its own chunk,
 * pages/Conversation.tsx). 2026-11-30: first paint 531.4 -> 357.0 KB once the chat page, the full-window helpers and
 * the chat's tap-to-open panels became lazy; chat page 467.6 KB.
 */
const FIRST_PAINT_BUDGET_KB = 400;
const CHAT_BUDGET_KB = 540;

// A variable path keeps tsc from type-checking the plain .mjs script.
const script = "../../../scripts/measure-surfaces.mjs";
// flake-scan-ok: a relative specifier, resolved from this file (not an absolute path)
const lib = await import(script);
const built: boolean = lib.hasBuild();
const skip = built ? false : "web build output missing: run `pnpm -s build` first to check the surface budgets";

test("every surface is its own lazy chunk and within its gzip budget", { skip }, async () => {
  const r = await lib.measureSurfaces();
  const kb = (n: number) => Math.round((n / 1024) * 10) / 10;
  assert.ok(r.first.gzip <= FIRST_PAINT_BUDGET_KB * 1024, `first paint is ${kb(r.first.gzip)} KB gzip, budget ${FIRST_PAINT_BUDGET_KB}`);
  assert.ok(r.chat.gzip <= CHAT_BUDGET_KB * 1024, `chat page is ${kb(r.chat.gzip)} KB gzip, budget ${CHAT_BUDGET_KB}`);
  assert.ok(r.chat.files > r.first.files, "the chat page is not its own lazy chunk: something imports pages/Conversation.tsx statically");
  for (const s of r.surfaces as Array<{ id: string; lazy: boolean; gzip: number }>) {
    assert.ok(s.lazy, `surface "${s.id}" is in the chat bundle: load its panel and card with import() (surfaces.ts "How to add a surface")`);
    const budget = BUDGET_KB[s.id];
    assert.ok(budget !== undefined, `surface "${s.id}" has no budget: add it to BUDGET_KB (it measures ${kb(s.gzip)} KB gzip)`);
    assert.ok(s.gzip <= budget * 1024, `surface "${s.id}" is ${kb(s.gzip)} KB gzip, budget ${budget}`);
  }
});

test("every budget belongs to a surface", { skip }, async () => {
  const ids = new Set((await lib.measureSurfaces()).surfaces.map((s: { id: string }) => s.id));
  for (const id of Object.keys(BUDGET_KB)) assert.ok(ids.has(id), `budget for unknown surface "${id}"`);
});

/**
 * Gzip budget in KB of the surface index every chat page carries (surfaces.ts and its small static imports), whatever
 * parts are on. 10.2 KB on 2026-11-30 before the split; 3.0 KB after it (the result readers moved to
 * surface-readers.ts, loaded on first use). The goal is under 5 KB (WORK_LIST "Tools inside the chat").
 */
// 5.3 on 2026-12-10: the "stuck-stop" entry took the index to 5.0 KB, "task-sensitivity" to 5.2 (every surface adds about 0.1 KB); the goal stays 5.
// 5.5 on 2026-12-11: "light-jobs" and "sites" (two more surfaces, about 0.1 KB each) took it to 5.3+.
const REGISTRY_BUDGET_KB = 5.5;

test("the surface registry stays within its gzip budget (needs no build)", async () => {
  const r = await lib.measureRegistry();
  const top = r.modules.slice(0, 3).map((m: { path: string; bytes: number }) => `${m.path} ${(m.bytes / 1024).toFixed(1)} KB`).join(", ");
  assert.ok(r.gzip <= REGISTRY_BUDGET_KB * 1024, `surface registry is ${(r.gzip / 1024).toFixed(1)} KB gzip, budget ${REGISTRY_BUDGET_KB} (largest: ${top})`);
  // Nothing a surface loads with import() may be pulled into the registry: no React component file is in it.
  assert.ok(r.modules.every((m: { path: string }) => !m.path.endsWith(".tsx")), "a .tsx file is in the surface registry: load it with import()");
});
