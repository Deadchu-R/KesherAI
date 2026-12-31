import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { menuTool, runDesigner, type MenuStore } from "./design-assistant.js";
import { DESIGN_CANVAS_KIND, designCanvasText, designCanvasTools } from "./design-canvas-tool.js";
import { DESIGN_PUBLISH_KIND, designPublishText, designPublishTools, driveText } from "./design-publish-tool.js";
import type { Shortcut } from "./menu-shortcuts.js";

const pages = [{ href: "#/images", label: "Images" }, { href: "#/models", label: "Models" }, { href: "#/knowledge", label: "Knowledge" }];
const first = { id: "a", label: "Self-work", href: "#/self-work" };
const second = { id: "b", label: "Sample", icon: "🐙", href: "https://sample.invalid" };
const ctx = { signal: new AbortController().signal } as never;

function menuStore(initial: Shortcut[], initialPins: string[] | null): MenuStore {
  let pins = initialPins;
  let shortcuts = initial;
  return {
    pins: () => pins,
    setPins: async (next) => void (pins = next),
    shortcuts: () => shortcuts,
    setShortcuts: async (next) => void (shortcuts = next),
  };
}

test("design assistant matches the Rust golden cases", async () => {
  const cases: { fn: string; input: unknown; out: unknown }[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, input, out });
  const list = [
    { id: "a", screen: "Usage", state: "new", receivedAt: "2" },
    { id: "b", screen: "Usage › x", state: "accepted", receivedAt: "1" },
    { id: "c", screen: "Agents", state: "closed" },
    { nope: true },
    null,
  ];
  const hebrewList = [
    { id: "a", screen: "#/לוח\r\nחדש | קבוצה", state: 7 },
    { id: "b", screen: "לוח\r\nחדש/קבוצה", state: "accepted" },
    { id: "c", screen: false, state: "changes" },
    { id: "d", screen: "מסך", state: "folder" },
    { id: "e", screen: "מסך", state: "superseded" },
    { id: "f", screen: "/» · ציור", state: "published" },
    { id: "g", screen: "עליון", state: "rejected" },
  ];
  add("canvas_kind", null, DESIGN_CANVAS_KIND);
  add("publish_kind", null, DESIGN_PUBLISH_KIND);
  for (const raw of [list, hebrewList, [], null, {}, "ציור", undefined]) {
    add("canvas_text", raw ?? null, designCanvasText(raw));
  }
  for (const ready of [true, false]) {
    const [tool] = designCanvasTools({ now: () => 7, store: () => ready ? { list: async () => list as never } : undefined });
    if (ready) add("canvas_spec", null, { risk: tool!.risk, spec: tool!.spec });
    add("canvas_tool", { ready, list, at: 7 }, await tool!.run({}, ctx));
  }

  const status = { dir: "ROOT/publish", isDefault: true, check: { exists: true, writable: true, reason: "", looksLikeDrive: false }, approved: 2, drive: { available: true, on: false } };
  const view = { uploaded: 2, total: 4, link: "https://drive.invalid/folders/sample", designs: [{ folder: "A", link: "https://drive.invalid/folders/a" }], pending: [{ file: "A/meta.json", error: "Upload failed" }, { file: "B/board.html" }] };
  const finished = { ...view, uploaded: 4, pending: [] };
  for (const value of [
    status,
    { ...status, lastBatch: { batchId: "b-1", at: "2099-01-01T10:00:00.000Z", dir: status.dir, written: 3, failed: [{ id: "x", error: "no page" }] } },
    { ...status, dir: "ROOT/ציור", isDefault: false, drive: { available: false, on: false }, check: { exists: false, writable: false, reason: "הדיסק מלא", looksLikeDrive: true } },
    { ...status, lastDrive: view, drive: { available: true, on: true } },
    { ...status, approved: "?", lastDrive: false },
  ]) {
    add("publish_text", value, designPublishText(value as never));
  }
  for (const value of [
    view,
    finished,
    { uploaded: 0, total: 0, designs: [], pending: [] },
    { uploaded: "?", total: false, link: "", designs: [], pending: [{ file: "ציור", error: "חסר" }, { file: "B", error: "" }, { file: "C" }, { file: "D" }] },
  ]) {
    add("drive_text", value, driveText(value as never));
  }
  for (const mode of ["ready", "missing", "refused"]) {
    const run = { uploaded: 2, failed: [] };
    const refusal = "Sign in to Google first (Settings › Google).";
    const tools = designPublishTools({
      now: () => 7,
      store: () => mode === "missing" ? undefined : {
        publishStatus: async () => status,
        retryDrive: async () => {
          if (mode === "refused") throw new Error(refusal);
          return { run, view: finished };
        },
      } as never,
    });
    for (const [index, tool] of tools.entries()) {
      if (mode === "ready") add("publish_spec", index, { risk: tool.risk, spec: tool.spec });
      add("publish_tool", { index, mode, at: 7, status, run, view: finished, refusal }, await tool.run({}, ctx));
    }
  }

  add("menu_spec", pages, (() => {
    const tool = menuTool(menuStore([], null), pages, []);
    return { risk: tool.risk, spec: tool.spec };
  })());
  const menuCases = [
    { args: { pins: ["#/models", "#/images", "#/models", "#/nope", "javascript:alert(1)", 7, null, {}] } },
    { args: { addShortcuts: [second, { label: "Bad", href: "javascript:alert(1)" }, { label: "Again", href: first.href }] } },
    { args: { shortcutOrder: ["sample", "sample", {}] }, initial: [first, second] },
    { args: { removeShortcuts: ["Self-work"] }, initial: [second, first] },
    { args: { removeShortcuts: [first.href] } },
    { args: { removeShortcuts: [] } },
    { args: {} },
    { args: { pins: [], addShortcuts: "wrong", shortcutOrder: false }, initial: [], pins: [], fallback: [] },
    { args: { pins: [false, ["ציור", null]], addShortcuts: [false, { label: "  לוח\t חדש ", href: " #/draw ", icon: " 🖌️✍️ ", image: "data:image/png;base64,AA==" }] } },
    { args: { addShortcuts: [null] } },
  ];
  for (const { args, initial = [first], pins = null, fallback = ["#/images"] } of menuCases) {
    const st = menuStore(initial, pins);
    const tool = menuTool(st, pages, fallback);
    const result = await tool.run(args, ctx).catch((e: Error) => ({ thrown: e.message }));
    const shortcuts = st.shortcuts().map((item) => {
      if (initial.some((previous) => previous.id === item.id)) return item;
      assert.match(item.id, /^[\w-]{1,40}$/);
      return { ...item, id: "generated" };
    });
    add("menu_tool", { pages, args, initial, pins, fallback }, { result, pins: st.pins(), shortcuts });
  }

  for (const hebrew of [false, true]) {
    const initial = hebrew ? [] : [first];
    const st = menuStore(initial, null);
    const text = hebrew ? "שנה את התפריט" : "put Knowledge first";
    const state = hebrew ? "התפריט ריק" : "";
    const answer = hebrew ? "<think>בדיקה</think>\n עוד <think>רגע</think> ציור." : "<think>done</think>Knowledge is first now.";
    const args = { pins: ["#/knowledge", "#/models"] };
    const contextTokens = hebrew ? 8_000 : undefined;
    let prompt = "";
    let turn = 0;
    const result = await runDesigner({
      text, state, hebrew, contextTokens, modelId: "m", tools: [menuTool(st, pages, [])], signal: new AbortController().signal,
      model: async (req) => {
        assert.deepEqual(req.tools.map((tool) => tool.name).filter((name) => name !== "ask_user" && name !== "request_access"), ["change_menu"]);
        if (!turn++) {
          prompt = req.messages.find((message) => message.role === "system")!.content;
          if (!hebrew) return { text: "", toolCalls: [{ id: "1", name: "change_menu", arguments: args }] };
        }
        return { text: answer, toolCalls: [] };
      },
    });
    add("designer_prompt", { state, hebrew }, prompt.split("\n")[0]);
    add("designer", { text, state, hebrew, contextTokens, answer, pages, initial, args }, { result, pins: st.pins() });
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("design_assistant", cases);
  assert.deepEqual(readGolden("design_assistant").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
  assert.ok(cases.every((value) => JSON.stringify(value).length <= 2000));
});
