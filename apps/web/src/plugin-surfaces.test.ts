import { test } from "node:test";
import assert from "node:assert/strict";
import { BUILT_IN, buildSurfaces, findSurface, itemFromResult, loadSurfaceReaders, openTarget } from "./surfaces.js";

// The readers (what each tool step made) load on first use in the app; load them before the tests read results.
await loadSurfaceReaders();
import { pluginAskMessage, pluginItemAddress, pluginSurface, pluginSurfaceId, surfaceFrameEvent, type PluginSurfaceDecl } from "./plugin-surfaces.js";

const notes: PluginSurfaceDecl = { pluginId: "example-notes", id: "note", title: { he: "פתק", en: "Note" }, kinds: ["note"], fileTypes: ["md"], card: "ui/note-card.html", panel: "ui/note.html", phone: "edit" };
const inst = { parts: [], pluginPages: [], pluginSurfaces: [notes] };

test("a plugin's declared surface registers beside the built-in ones, with its own id", () => {
  const list = buildSurfaces(BUILT_IN, inst);
  const s = list.find((x) => x.id === "example-notes:note")!;
  assert.ok(s);
  assert.equal(s.phone, "edit");
  assert.deepEqual(s.kinds, ["note"]);
  assert.ok(s.card && typeof s.panel === "function");
  assert.equal(findSurface("example-notes:note")?.title.en, "Note");
  // Without the plugin (not installed or off) nothing is registered.
  assert.equal(buildSurfaces(BUILT_IN, { parts: [], pluginPages: [] }).some((x) => x.id.includes(":")), false);
  assert.equal(pluginSurfaceId("a", "b"), "a:b");
});

test("a surface with no card declared gets the chat's plain card", () => {
  const { card: _c, ...bare } = notes;
  assert.equal(pluginSurface(bare).card, undefined);
});

test("a result naming a notes item by address opens the notes surface, and only that plugin's", () => {
  const list = buildSurfaces(BUILT_IN, inst);
  const addr = pluginItemAddress("example-notes", "note", "n-12");
  assert.equal(addr, "#/s/example-notes/note/n-12");
  const it = itemFromResult(list, "open_in_chat", true, `Opened in the chat: ${addr}\nThe user sees it in the side panel.`);
  assert.deepEqual(it, { surface: "example-notes:note", kind: "note", id: "n-12" });
  assert.equal(itemFromResult(list, "notes_add", true, `Saved. The user sees it at ${addr}.`)?.id, "n-12");
  // A failure, another plugin's address, and a malformed one open nothing.
  assert.equal(itemFromResult(list, "x", false, addr), undefined);
  assert.equal(itemFromResult(list, "x", true, "#/s/other-plugin/note/n-1"), undefined);
  assert.equal(itemFromResult(list, "x", true, "#/s/example-notes/note/"), undefined);
});

test("a chat file of a declared type opens in the plugin surface; the built-in surfaces keep theirs", () => {
  const list = buildSurfaces(BUILT_IN, inst);
  assert.equal((openTarget(BUILT_IN, list, "shared/todo.md") as { surface: { id: string } }).surface.id, "example-notes:note");
  assert.equal((openTarget(BUILT_IN, list, "shared/a.docx") as { surface: { id: string } }).surface.id, "word");
});

test("the ask message carries the item, the selected text (capped) and the question, in both languages", () => {
  const base = { surface: "Note", title: "Plan", id: "n-1", selection: "x".repeat(5000), instruction: "Shorter?" };
  const en = pluginAskMessage({ ...base, he: false });
  assert.match(en, /^About the Note "Plan" \(n-1\):/);
  assert.ok(en.length < 4200 && en.endsWith("Shorter?"));
  assert.match(pluginAskMessage({ ...base, he: true }), /^על Note "Plan" \(n-1\)/);
});

test("surfaceFrameEvent: selection capped, saved label one short line, other methods ignored", () => {
  assert.deepEqual(surfaceFrameEvent("surface.selection", { text: "abc" }), { type: "selection", text: "abc" });
  assert.equal((surfaceFrameEvent("surface.selection", { text: "x".repeat(5000) }) as { text: string }).text.length, 4000);
  assert.deepEqual(surfaceFrameEvent("surface.selection", {}), { type: "selection", text: "" });
  assert.deepEqual(surfaceFrameEvent("surface.saved", { label: "  v3\n saved " }), { type: "saved", label: "v3 saved" });
  assert.equal((surfaceFrameEvent("surface.saved", { label: "y".repeat(99) }) as { label: string }).label.length, 40);
  assert.equal(surfaceFrameEvent("surface.ask", {}), undefined);
});

test("plugin cards are live unless the user made them static (kept per surface)", async () => {
  const { readCardLive, writeCardLive } = await import("./plugin-surfaces.js");
  const m = new Map<string, string>();
  const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  assert.equal(readCardLive(store, "p:note"), true);
  writeCardLive(store, "p:note", false);
  assert.equal(readCardLive(store, "p:note"), false);
  assert.equal(readCardLive(store, "p:board"), true, "another surface is unaffected");
  writeCardLive(store, "p:note", true);
  assert.equal(m.size, 0);
  assert.equal(readCardLive({ getItem: () => { throw new Error("blocked"); } }, "p:note"), true);
});
