import { test } from "node:test";
import assert from "node:assert/strict";
import { itemFromResult as docFromResult } from "./doc-items.js";
import { BUILT_IN, buildSurfaces, itemFromResult, loadSurfaceReaders, openTarget, openedFile, resultExtra, surfaceSelection } from "./surfaces.js";

// The readers (what each tool step made) load on first use in the app; load them before the tests read results.
await loadSurfaceReaders();

const ids = (l: ReadonlyArray<{ id: string }>) => l.map((s) => s.id);
const nothing = { parts: [], pluginPages: [] };

test("the registry is built from what is installed: an off part or an unloaded plugin is not registered", () => {
  assert.deepEqual(ids(buildSurfaces(BUILT_IN, nothing)), ["doc", "sheet", "deck", "code", "image", "blueprint", "model", "scenes", "video", "sound", "control", "remote-control", "word", "page", "flights", "stays", "travel-compare", "travel-best", "tours", "research-reader", "engine-agent", "fanout-trace", "engine-workspace", "game-dev-team", "provider-usage", "gemini-code", "lead-status", "design-publish", "design-canvas", "gemini-batch", "companion", "plugin-sandbox", "connector-compat", "plugin-updates", "notify-categories", "watch-notify-test", "connector-tools", "my-screen", "app-updates", "autonomy", "stale-move", "task-sensitivity", "stuck-stop", "step-permissions", "autonomy-budget", "light-jobs", "figma-comments", "moe-models", "who-waits", "sites", "limit-fallback", "dispatcher", "agent-board", "task-review", "logs", "own-network", "processor", "device-target", "schedule", "computer-help", "question-box"]);
  const on = buildSurfaces(BUILT_IN, { parts: [{ id: "image-editor", on: true }, { id: "model-editor", on: false }], pluginPages: [{ pluginId: "image-editor" }, { pluginId: "model-editor" }] });
  assert.deepEqual(ids(on), ["doc", "sheet", "deck", "code", "image", "blueprint", "model", "scenes", "video", "sound", "control", "remote-control", "word", "page", "flights", "stays", "travel-compare", "travel-best", "tours", "research-reader", "engine-agent", "fanout-trace", "engine-workspace", "game-dev-team", "provider-usage", "gemini-code", "lead-status", "design-publish", "design-canvas", "gemini-batch", "companion", "plugin-sandbox", "connector-compat", "plugin-updates", "notify-categories", "watch-notify-test", "connector-tools", "my-screen", "app-updates", "autonomy", "stale-move", "task-sensitivity", "stuck-stop", "step-permissions", "autonomy-budget", "light-jobs", "figma-comments", "moe-models", "who-waits", "sites", "limit-fallback", "dispatcher", "agent-board", "task-review", "logs", "own-network", "processor", "device-target", "schedule", "computer-help", "question-box", "image-editor"]);
  // A part the server does not list counts as on (as partOn does), but its plugin page must be loaded.
  assert.deepEqual(ids(buildSurfaces(BUILT_IN, { parts: [], pluginPages: [{ pluginId: "sound-editor" }] })), ["doc", "sheet", "deck", "code", "image", "blueprint", "model", "scenes", "video", "sound", "control", "remote-control", "word", "page", "flights", "stays", "travel-compare", "travel-best", "tours", "research-reader", "engine-agent", "fanout-trace", "engine-workspace", "game-dev-team", "provider-usage", "gemini-code", "lead-status", "design-publish", "design-canvas", "gemini-batch", "companion", "plugin-sandbox", "connector-compat", "plugin-updates", "notify-categories", "watch-notify-test", "connector-tools", "my-screen", "app-updates", "autonomy", "stale-move", "task-sensitivity", "stuck-stop", "step-permissions", "autonomy-budget", "light-jobs", "figma-comments", "moe-models", "who-waits", "sites", "limit-fallback", "dispatcher", "agent-board", "task-review", "logs", "own-network", "processor", "device-target", "schedule", "computer-help", "question-box", "sound-editor"]);
});

test("the surface contract: every surface has an id, kinds, a lazy panel, tools, phone and versions", () => {
  const seen = new Set<string>();
  for (const s of BUILT_IN) {
    assert.ok(!seen.has(s.id), s.id);
    seen.add(s.id);
    assert.ok(s.kinds.length > 0 && typeof s.panel === "function" && Array.isArray(s.tools));
    assert.ok(["edit", "view+ask", "open-on-pc"].includes(s.phone));
    assert.ok(["server", "none"].includes(s.versions));
    if (s.plugin) assert.ok(s.part, `${s.id}: a plugin surface belongs to a part`);
  }
});

test("game-dev team settings open an editable chat surface from the settings tool", () => {
  const list = buildSurfaces(BUILT_IN, nothing);
  const extra = { surface: { kind: "game-dev-team", data: {} } };
  assert.deepEqual(itemFromResult(list, "game_dev_team_settings", true, "", extra), { surface: "game-dev-team", kind: "game-dev-team", id: "game-dev-team" });
  assert.equal(itemFromResult(list, "game_dev_team_settings", false, "", extra), undefined);
  assert.equal(list.find((surface) => surface.id === "game-dev-team")?.phone, "edit");
});

test("doc, sheet and deck open through the registry exactly as before", () => {
  const list = buildSurfaces(BUILT_IN, nothing);
  const cases: Array<[string, string]> = [
    ["document", "Saved v3 (120 words). The user sees it at #/docs/chat-c1."],
    ["sheet", "Saved v2. The user sees it at #/sheets/abc-1.\nA1: x"],
    ["slides", "Saved v5: 4 slides. The user sees it at #/slides/d9.\n…"],
    ["document", "# Title\n\nsee #/docs/x"],
    ["document", "Saved (3 words). The user sees it at #/docs/x."],
    ["write_file", "Saved v2 at #/docs/x"],
    ["sheet", "Saved v2 at #/docs/x"],
  ];
  for (const [tool, out] of cases) {
    const before = docFromResult(tool, true, out);
    const now = itemFromResult(list, tool, true, out);
    assert.deepEqual(now && { kind: now.kind, id: now.id, ver: now.ver }, before && { kind: before.kind, id: before.id, ver: before.ver }, `${tool}: ${out}`);
    if (now) assert.equal(now.surface, now.kind);
  }
  assert.equal(itemFromResult(list, "document", false, "Saved v2 at #/docs/x"), undefined);
  // The doc surfaces keep DocPanel's panel class and the selection message.
  const doc = list.find((s) => s.id === "doc")!;
  assert.equal(doc.panelClass, "doc-panel");
  const msg = surfaceSelection(doc, { item: { surface: "doc", kind: "doc", id: "d1" }, title: "T", selection: "a", instruction: "why?", change: true, he: false });
  assert.match(msg ?? "", /Use the document tool with id "d1"/);
});

test("open_in_chat: an item address opens its doc surface; a file is mapped by its type", () => {
  const list = buildSurfaces(BUILT_IN, { parts: [{ id: "image-editor", on: true }, { id: "model-editor", on: false }], pluginPages: [{ pluginId: "image-editor" }] });
  assert.deepEqual(itemFromResult(list, "open_in_chat", true, "Opened in the chat: #/sheets/s1\nThe user sees it."), { surface: "sheet", kind: "sheet", id: "s1" });
  assert.equal(itemFromResult(list, "open_in_chat", true, "Opened in the chat: shared/hero.png"), undefined);
  assert.equal(openedFile("open_in_chat", true, "Opened in the chat: shared/my hero.png\nThe user sees it."), "shared/my hero.png");
  assert.equal(openedFile("open_in_chat", true, "Opened in the chat: #/docs/d1"), undefined);
  assert.equal(openedFile("open_in_chat", false, "Opened in the chat: a.png"), undefined);
  assert.equal(openedFile("send_file", true, "Opened in the chat: a.png"), undefined);
});

test("Open in chat by file type: the installed surface, else the install offer for its part, else nothing", () => {
  const list = buildSurfaces(BUILT_IN, { parts: [{ id: "image-editor", on: true }, { id: "model-editor", on: false }], pluginPages: [{ pluginId: "image-editor" }] });
  const pic = openTarget(BUILT_IN, list, "shared/Hero.PNG");
  assert.ok(pic && !("install" in pic) && pic.surface.id === "image");
  const model = openTarget(BUILT_IN, list, "out/ship.glb");
  // The built-in 3D viewer opens a model with no install; the 3D editor is offered from inside it.
  assert.ok(model && !("install" in model) && model.surface.id === "model");
  // A song opens in the sound surface (always there); the sound editor is its "Full editor".
  const song = openTarget(BUILT_IN, list, "song.mp3");
  assert.ok(song && !("install" in song) && song.surface.id === "sound");
  assert.equal(openTarget(BUILT_IN, list, "notes.txt"), undefined);
});

test("image surface: generate_image / edit_image results make a card, a picture file opens it, a region becomes the chat message", () => {
  const list = buildSurfaces(BUILT_IN, nothing);
  const A = "0f8fad5b-d9cb-469f-a165-70867728950e";
  assert.deepEqual(itemFromResult(list, "generate_image", true, "Generated 1 image(s).", { assetIds: [A] }), { surface: "image", kind: "image", id: A });
  assert.deepEqual(itemFromResult(list, "edit_image", true, `Edited (ids: ${A}).`), { surface: "image", kind: "image", id: A });
  assert.equal(itemFromResult(list, "generate_image", false, "x", { assetIds: [A] }), undefined);
  assert.equal(itemFromResult(list, "make_music", true, "Made", { assetIds: [A] }), undefined);
  const img = BUILT_IN.find((s) => s.id === "image")!;
  assert.equal(img.versions, "server");
  assert.equal(img.phone, "edit");
  assert.ok(["a.png", "b.jpg", "c.webp", "d.gif"].every((f) => img.fileTypes!.test(f)));
  const item = { surface: "image", kind: "image", id: A };
  const msg = (he: boolean) => surfaceSelection(img, { item, title: "fox", selection: "10,20,100,50/400×200", instruction: "what is it?", change: false, he }) ?? "";
  assert.match(msg(false), /about this area: x=10, y=20, width=100, height=50 \(of 400×200/);
  assert.match(msg(true), /על האזור הזה/);
});

test("blueprint surface: graph write results make a card, Shader Graph / Godot files open it, it is view+ask on the phone", () => {
  const list = buildSurfaces(BUILT_IN, { parts: [], pluginPages: [] });
  assert.ok(list.some((s) => s.id === "blueprint"));
  const out = `Done.\n[graph-change] ${JSON.stringify({ path: "/Game/BP_A.BP_A", graph: "EventGraph", kind: "unreal", nodes: 3, added: [], removed: [], changed: [], links: 0, unlinked: 0 })}`;
  const it = itemFromResult(list, "unreal_change_graph", true, out);
  assert.equal(it?.surface, "blueprint");
  assert.equal(it?.id, "/Game/BP_A.BP_A");
  assert.equal(it?.data, out);
  assert.equal(itemFromResult(list, "unreal_change_graph", true, "Applied 1/1 operations."), undefined);
  const bp = BUILT_IN.find((s) => s.id === "blueprint")!;
  assert.equal(bp.phone, "view+ask");
  assert.deepEqual([...bp.tools], ["unreal_change_graph", "unity_change_graph"]);
  // Unity Shader Graph and Godot visual-shader files in the chat open it; other files do not.
  assert.ok(bp.fileTypes?.test("Water.shadergraph") && bp.fileTypes.test("water.tres"));
  assert.ok(!bp.fileTypes?.test("notes.txt"));
});

test("flights surface: a flight_prices step with price data makes the flights card; the phone views and asks", () => {
  const list = buildSurfaces(BUILT_IN, nothing);
  const data = { from: "TLV", to: "FCO", month: "2027-03", calendar: { out: [{ date: "2027-03-09", price: 41, direct: null, airline: "W6", transfers: 1 }] }, options: [], hubs: [], fetchedAt: 5, stale: false, errors: [], source: "Travelpayouts" };
  const extra = resultExtra({ surface: { kind: "flight-prices", data } });
  const it = itemFromResult(list, "flight_prices", true, "Flight prices TLV→FCO 2027-03 (USD).", extra);
  assert.equal(it?.surface, "flights");
  assert.equal(it?.id, "TLV-FCO-2027-03-5");
  assert.equal(itemFromResult(list, "flight_prices", true, "Error: no key"), undefined);
  assert.equal(BUILT_IN.find((s) => s.id === "flights")!.phone, "view+ask");
});

test("every built-in surface's reader has an index entry, and the index carries no reader itself", async () => {
  const { READERS } = await import("./surface-readers.js");
  for (const id of Object.keys(READERS)) assert.ok(BUILT_IN.some((s) => s.id === id), `reader for unknown surface "${id}"`);
  // Index entries carry no reader of their own: that half stays out of the index every chat page loads.
  assert.ok(BUILT_IN.every((s) => !s.fromResult && !s.selection));
});

import { LEAD_DATA_KIND, leadFromResult } from "./lead-surface.js";

test("lead_status opens the lead-status surface (only its own successful step with a read time)", () => {
  const ok = leadFromResult("lead_status", true, { surface: { kind: LEAD_DATA_KIND, data: { at: 1764878400000 } } });
  assert.deepEqual(ok, { kind: "lead-status", id: "lead-1764878400000", title: "Lead chat", data: "{\"at\":1764878400000}" });
  assert.equal(leadFromResult("lead_status", false, { surface: { kind: LEAD_DATA_KIND, data: { at: 1 } } }), undefined);
  assert.equal(leadFromResult("provider_usage", true, { surface: { kind: LEAD_DATA_KIND, data: { at: 1 } } }), undefined);
  assert.equal(leadFromResult("lead_status", true, { surface: { kind: LEAD_DATA_KIND, data: { at: "x" } } }), undefined);
  const s = BUILT_IN.find((x) => x.id === "lead-status")!;
  assert.deepEqual([s.kinds, s.tools, s.phone], [["lead-status"], ["lead_status"], "view+ask"]);
  assert.deepEqual(s.title, { he: "שיחת ניהול", en: "Lead chat" });
});

import { DESIGN_PUBLISH_KIND, designPublishFromResult } from "./design-publish-surface.js";
import { DESIGN_CANVAS_KIND, designCanvasFromResult } from "./design-canvas-surface.js";

test("design_publish_status opens the design-publish surface (only its own successful step with a read time)", () => {
  const ok = designPublishFromResult("design_publish_status", true, { surface: { kind: DESIGN_PUBLISH_KIND, data: { at: 1764878400000 } } });
  assert.deepEqual(ok, { kind: "design-publish", id: "design-publish-1764878400000", title: "Publish folder", data: "{\"at\":1764878400000}" });
  assert.equal(designPublishFromResult("design_publish_status", false, { surface: { kind: DESIGN_PUBLISH_KIND, data: { at: 1 } } }), undefined);
  assert.equal(designPublishFromResult("lead_status", true, { surface: { kind: DESIGN_PUBLISH_KIND, data: { at: 1 } } }), undefined);
  assert.equal(designPublishFromResult("design_publish_status", true, { surface: { kind: DESIGN_PUBLISH_KIND, data: { at: "x" } } }), undefined);
  assert.equal(designPublishFromResult("design_drive_retry", true, { surface: { kind: DESIGN_PUBLISH_KIND, data: { at: 2 } } })?.id, "design-publish-2", "the Drive retry shows the same card, now with the new Drive state");
  const s = BUILT_IN.find((x) => x.id === "design-publish")!;
  assert.deepEqual([s.kinds, s.tools, s.phone], [["design-publish"], ["design_publish_status", "design_drive_retry"], "view+ask"]);
});

import { COMPANION_DATA_KIND, companionFromResult } from "./companion-surface.js";

test("companion_status opens the companion surface (only its own successful step with a read time)", () => {
  const ok = companionFromResult("companion_status", true, { surface: { kind: COMPANION_DATA_KIND, data: { at: 1764878400000 } } });
  assert.deepEqual(ok, { kind: "companion", id: "companion-1764878400000", title: "Kesher Companion", data: "{\"at\":1764878400000}" });
  assert.equal(companionFromResult("companion_status", false, { surface: { kind: COMPANION_DATA_KIND, data: { at: 1 } } }), undefined);
  assert.equal(companionFromResult("lead_status", true, { surface: { kind: COMPANION_DATA_KIND, data: { at: 1 } } }), undefined);
  assert.equal(companionFromResult("companion_status", true, { surface: { kind: COMPANION_DATA_KIND, data: { at: "x" } } }), undefined);
  const s = BUILT_IN.find((x) => x.id === "companion")!;
  assert.deepEqual([s.kinds, s.tools, s.phone], [["companion"], ["companion_status"], "view+ask"]);
});

import { REMOTE_DATA_KIND, cardCanWake, pickCloudModel, remoteCardLine, remoteFromResult } from "./remote-surface.js";

test("remote_control_status opens the remote-control surface (only its own successful step with a read time)", () => {
  const ok = remoteFromResult("remote_control_status", true, { surface: { kind: REMOTE_DATA_KIND, data: { at: 1764878400000, monitors: 3 } } });
  assert.deepEqual(ok, { kind: "remote-control", id: "remote-control-1764878400000", title: "Remote control", data: "{\"at\":1764878400000,\"monitors\":3}" });
  assert.equal(remoteFromResult("remote_control_status", false, { surface: { kind: REMOTE_DATA_KIND, data: { at: 1 } } }), undefined);
  for (const tool of ["remote_capture_status", "remote_capture_set", "remote_capture_measure"]) assert.ok(remoteFromResult(tool, true, { surface: { kind: REMOTE_DATA_KIND, data: { at: 1, monitors: 0 } } }), tool);
  assert.equal(remoteFromResult("companion_status", true, { surface: { kind: REMOTE_DATA_KIND, data: { at: 1 } } }), undefined);
  assert.equal(remoteFromResult("remote_control_status", true, { surface: { kind: "other", data: { at: 1 } } }), undefined);
  assert.equal(JSON.parse(remoteFromResult("remote_control_status", true, { surface: { kind: REMOTE_DATA_KIND, data: { at: 1, monitors: 9999 } } })!.data).monitors, 16, "a wild count is capped");
});

test("the remote-control card says its state in Hebrew and English", () => {
  const on = { enabled: true, hasPin: true, active: false };
  assert.match(remoteCardLine(on, 2, false), /Ready.*2 monitors/);
  assert.match(remoteCardLine(on, 2, true), /מוכן.*2 מסכים/);
  assert.match(remoteCardLine({ ...on, active: true }, 1, false), /in control now$/);
  assert.match(remoteCardLine({ ...on, enabled: false }, 0, false), /^Off/);
  assert.match(remoteCardLine({ ...on, hasPin: false }, 0, true), /דרוש קוד/);
  assert.equal(remoteCardLine(undefined, 0, false), "Checking…");
  // RemoteWakeNote, compact chat card: the screens' state, and Wake only in the tab that holds the session.
  const off = { ...on, active: true, screens: "off" as const };
  assert.match(remoteCardLine(off, 2, false), /screens are off · Keeping it awake/);
  assert.match(remoteCardLine(off, 2, true), /מסכי המחשב כבויים/);
  assert.match(remoteCardLine({ ...off, screens: "none" }, 1, false), /^No screen found/);
  assert.equal(cardCanWake(off, "tok"), true);
  assert.equal(cardCanWake(off, null), false, "another device has no token to wake with");
  assert.equal(cardCanWake({ ...off, screens: "none" }, "tok"), false, "no monitor: nothing to wake");
  assert.equal(cardCanWake({ ...off, active: false }, "tok"), false);
  assert.equal(cardCanWake(undefined, "tok"), false);
  // The cloud button: the first non-local model, none when the chat is already on a cloud model.
  const ms = [{ id: "l1", location: "local" }, { id: "c1", location: "cloud" }, { id: "c2", location: "cloud" }];
  assert.equal(pickCloudModel(ms, "l1")?.id, "c1");
  assert.equal(pickCloudModel(ms, "c2"), undefined);
  assert.equal(pickCloudModel([ms[0]!], "l1"), undefined);
});

import { GEMINI_BATCH_KIND, geminiBatchFromResult } from "./gemini-batch-surface.js";

test("gemini_batch_status opens the gemini-batch surface (only its own successful step with a read time)", () => {
  const ok = geminiBatchFromResult("gemini_batch_status", true, { surface: { kind: GEMINI_BATCH_KIND, data: { at: 1764878400000 } } });
  assert.deepEqual(ok, { kind: "gemini-batch", id: "gemini-batch-1764878400000", title: "Copy many for Gemini", data: "{\"at\":1764878400000}" });
  assert.equal(geminiBatchFromResult("gemini_batch_status", false, { surface: { kind: GEMINI_BATCH_KIND, data: { at: 1 } } }), undefined);
  assert.equal(geminiBatchFromResult("design_publish_status", true, { surface: { kind: GEMINI_BATCH_KIND, data: { at: 1 } } }), undefined);
  assert.equal(geminiBatchFromResult("gemini_batch_status", true, { surface: { kind: GEMINI_BATCH_KIND, data: { at: "x" } } }), undefined);
  const s = BUILT_IN.find((x) => x.id === "gemini-batch")!;
  assert.deepEqual([s.kinds, s.tools, s.phone], [["gemini-batch"], ["gemini_batch_status"], "view+ask"]);
});

test("design_canvas_status opens the design-canvas surface (only its own successful step with a read time)", () => {
  const ok = designCanvasFromResult("design_canvas_status", true, { surface: { kind: DESIGN_CANVAS_KIND, data: { at: 1765065600000 } } });
  assert.deepEqual(ok, { kind: "design-canvas", id: "design-canvas-1765065600000", title: "Design canvas", data: "{\"at\":1765065600000}" });
  assert.equal(designCanvasFromResult("design_canvas_status", false, { surface: { kind: DESIGN_CANVAS_KIND, data: { at: 1 } } }), undefined);
  assert.equal(designCanvasFromResult("design_publish_status", true, { surface: { kind: DESIGN_CANVAS_KIND, data: { at: 1 } } }), undefined);
  assert.equal(designCanvasFromResult("design_canvas_status", true, { surface: { kind: DESIGN_CANVAS_KIND, data: {} } }), undefined);
  const s = BUILT_IN.find((x) => x.id === "design-canvas")!;
  assert.deepEqual([s.kinds, s.tools, s.phone], [["design-canvas"], ["design_canvas_status"], "view+ask"]);
});
