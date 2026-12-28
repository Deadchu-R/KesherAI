import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentTool } from "@kesher/agent";
import { COMPUTER_NOTE, computerGroup, forTelegram, groupOfTool, groupsByWords, withoutOff } from "./chat-tool-groups.js";

const tool = (name: string): AgentTool => ({ risk: "safe", spec: { name, description: "", inputSchema: { type: "object", properties: {} } }, run: async () => ({ output: "" }) });

test("a chat written from Telegram never gets the screen, the browser or code that runs in a game engine", () => {
  const names = ["read_file", "computer_screenshot", "computer_batch", "browser_open", "make_music", "unity_status", "unity_script_eval", "unity_write_script", "unreal_status", "unreal_python", "unreal_compile", "android_run_on_phone", "remember"];
  const g = forTelegram({ tools: names.map(tool), notes: [COMPUTER_NOTE, "Other line"] });
  assert.deepEqual(g.tools.map((t) => t.spec.name), ["read_file", "make_music", "unity_status", "unreal_status", "remember"]);
  assert.equal(g.notes.includes(COMPUTER_NOTE), false);
  assert.match(g.notes.at(-1)!, /written from Telegram/);
});

test("a chat written from Telegram gets no Fab tool: both open a page in the browser pane", () => {
  assert.deepEqual(forTelegram({ tools: ["fab_search", "fab_open", "read_file"].map(tool), notes: [] }).tools.map((t) => t.spec.name), ["read_file"]);
});

test("the computer group's note comes only with its tools", () => {
  assert.deepEqual(computerGroup([]).notes, []);
  assert.deepEqual(computerGroup([tool("computer_screenshot")]).notes, [COMPUTER_NOTE]);
});

test("Hebrew and English requests point at their tool groups by words", () => {
  assert.deepEqual(groupsByWords("תצייר לי חתול"), ["images"]);
  assert.deepEqual(groupsByWords("Draw me a cat"), ["images"]);
  assert.ok(groupsByWords("תפתח את האתר של ynet").includes("browser"));
  assert.ok(groupsByWords("open the website").includes("browser"));
  assert.deepEqual(groupsByWords("תכתוב מסמך על הפרויקט"), ["docs"]);
  assert.ok(groupsByWords("write a report").includes("docs"));
  assert.ok(groupsByWords("שנה את הסצנה ביוניטי").includes("unity"));
  assert.deepEqual(groupsByWords("מה שלומך?"), []);
  // English words match at a word's start only ("cat" is not "catalog"; "page" not in "rampage").
  assert.deepEqual(groupsByWords("a rampage"), []);
});

test("natural browser and computer requests reach their groups (Phase 7)", () => {
  for (const t of ["תפתח לי את האתר", "תלחץ על הכפתור הכחול", "תבדוק למה הכפתור לא עובד", "תמלא את הטופס בדף", "תראה לי את הדף בתצוגת מובייל", "יש שגיאה בקונסול", "click the Send button", "fill in the form", "check it in mobile view", "try my change"])
    assert.ok(groupsByWords(t).includes("browser"), t);
  for (const t of ["תזיז את החלון למסך השני", "תלחץ על הכפתור בפנקס רשימות", "move the window to the second monitor", "open file explorer", "drag the file to the taskbar"])
    assert.ok(groupsByWords(t).includes("computer"), t);
  assert.ok(!groupsByWords("תכתוב מסמך על הפרויקט").includes("browser"));
  // English words at a word's start: "table", "format" and "dragon" are not browser or computer requests.
  for (const t of ["make a table", "format this text", "draw a dragon"]) assert.ok(!groupsByWords(t).some((g) => g === "browser" || g === "computer"), t);
});

test("every tool is in at most one group, the first that matches", () => {
  assert.equal(groupOfTool("generate_image"), "images");
  assert.equal(groupOfTool("browser_open"), "browser");
  assert.equal(groupOfTool("search"), "files");
  assert.equal(groupOfTool("web_search"), "web");
  assert.equal(groupOfTool("mcp_github_list"), undefined);
});

test("switches in the + menu take a group's tools and a connector's tools out", () => {
  const tools = ["generate_image", "read_file", "browser_open", "mcp_github_list", "mcp_notion_find"].map(tool);
  const left = withoutOff(tools, ["images", "mcp:github"], (s) => `mcp_${s}_`).map((t) => t.spec.name);
  assert.deepEqual(left, ["read_file", "browser_open", "mcp_notion_find"]);
  assert.equal(withoutOff(tools, [], (s) => s), tools);
});

test("asksToCreate: a pure create request needs no search; a lookup or a link makes it a search again", async () => {
  const { asksToCreate } = await import("./chat-tool-groups.js");
  for (const t of ["תיצור לי תמונה של חתול", "תיצור לי שיר על הקיץ", "תכתוב לי מסמך על חוסמי בטא", "write me a python script that sorts files", "create a logo for my game", "make a song about Hollow Knight"]) assert.equal(asksToCreate(t), true, t);
  for (const t of ["חפש באינטרנט מה זה Hollow Knight ותכתוב מסמך", "write a report on the latest AI news", "create a summary of https://example.com/a", "מה השעה", "what is a prefab"]) assert.equal(asksToCreate(t), false, t);
});

test("the texture audit sits in the game-project group", () => {
  assert.equal(groupOfTool("game_texture_audit"), "games");
});

test("every engine tool registered in the source belongs to its engine's group, and file-writing ones stay off Telegram", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const dir = new URL(".", import.meta.url);
  const found = new Map<string, string>();
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".ts") || f.endsWith(".test.ts")) continue;
    for (const m of readFileSync(new URL(f, dir), "utf8").matchAll(/\bname: "((?:unity|unreal|uefn|godot)_[a-z0-9_]+)"/g)) found.set(m[1]!, f);
  }
  for (const n of ["unity_asset_write", "unity_vfx_read", "unity_project_check", "unity_meta_check", "unity_build_scenes_check", "unreal_niagara_check", "godot_project_check", "unreal_project_check"]) assert.ok(found.has(n), `${n} is registered`);
  for (const [name, file] of found) {
    const want = name.startsWith("unity_") ? "unity" : name.startsWith("godot_") ? "godot" : "unreal";
    assert.equal(groupOfTool(name), want, `${name} (${file})`);
  }
  assert.equal(forTelegram({ tools: [tool("unity_asset_write"), tool("unity_vfx_read")], notes: [] }).tools.map((t) => t.spec.name).join(), "unity_vfx_read");
});
