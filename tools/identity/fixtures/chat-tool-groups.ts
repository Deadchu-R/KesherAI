/** Golden cases for chat_tool_groups.rs (CP7.3): chat-tool-groups.ts. Made-up data only. */
import { asksForMusic, asksToBrowse, asksToCreate, CHAT_TOOL_GROUPS, computerGroup, connectorKey, forTelegram, groupOfTool, groupsByWords, withoutOff } from "../../../packages/core/src/chat-tool-groups.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

add("table", null, CHAT_TOOL_GROUPS.map((g) => ({ id: g.id, he: g.he, en: g.en, about: g.about, words: g.words, needs: g.needs ?? null })));

// Every name the group patterns list, with the usual near misses.
const listed = CHAT_TOOL_GROUPS.flatMap((g) => g.tools.source.match(/[a-z_0-9]{3,}/g) ?? []);
const names = [...new Set([
  ...listed, ...listed.map((n) => `${n}x`), ...listed.map((n) => `x${n}`), ...listed.map((n) => `${n}_more`), ...listed.map((n) => n.toUpperCase()),
  "computer_batch", "browser_click", "unity_script_eval", "unity_write_script", "unity_asset_write", "unreal_write_source", "unreal_python", "unreal_compile", "unreal_package", "unreal_create_project", "unreal_open_editor", "unreal_port_plugin", "unreal_list", "android_run_on_phone", "change_setting", "quick_large",
  "helper_start", "helper_", "video_trim", "model_lod", "level_move", "game_find", "gmail_send", "calendar_add", "drive_get", "travel_search", "fab_open", "fab_search", "web_click", "uefn_build", "godot_run", "collab_check", "mcp__x__computer_batch", "",
])];
for (const name of names) add("group", name, groupOfTool(name));
const tools = names.map((name) => ({ spec: { name } })) as any[];
const telegram = forTelegram({ tools, notes: ["a", computerGroup(tools).notes[0]!, "b"] });
add("telegram", { names, notes: ["a", computerGroup(tools).notes[0], "b"] }, { tools: telegram.tools.map((t) => t.spec.name), notes: telegram.notes });
for (const list of [[], ["computer_batch"]]) add("computer", list, computerGroup(list.map((name) => ({ spec: { name } })) as any[]).notes);
for (const off of [undefined, [], ["images", "video"], ["mcp:srv"], ["computer", "mcp:a", "mcp:b"], ["nothing"]]) {
  const set = ["generate_image", "video_trim", "computer_batch", "read_file", "mcp__srv__x", "mcp__a__y", "mcp__b__z", "mcp__c__w", "unknown"];
  add("off", { names: set, off: off ?? [] }, withoutOff(set.map((name) => ({ spec: { name } })) as any[], off, (s) => `mcp__${s}__`).map((t) => t.spec.name));
}
add("key", "srv", connectorKey("srv"));

const words = CHAT_TOOL_GROUPS.flatMap((g) => g.words);
const sentences = [
  "", "hello there", "תצייר לי חתול", "לצייר", "Draw me a cat", "withdraw money", "a drawing", "I like the photograph", "היום", "mp3", "a song please", "songs", "songbird", "write me a song about rain", "כתוב לי שיר", "תכתוב שירים", "שירות לקוחות", "והשיר הזה", "ושל השירה", "אמפי 3", "אמפי3", "השיר היפה", "a picture of music", "music video cover", "תמונה לשיר",
  "תיצור לי תמונה של כלב", "צור מסמך", "תכין מצגת", "make a report", "remake the report", "make_report", "create a game", "write code", "צייר", "לחן לי מנגינה", "make a picture and search for it", "תיצור תמונה ותבדוק מחירים", "אמת", "אמתx", "זה אמת\u017f", "look up and write a story", "lookup the news and write a guide", "write a story https://x.io", "write an up-to-date report", "make it", "the report", "stories", "Make A Poem", "MAKE A LOGO", "ſong ſearch", "make a ſtory", "\u212atrack", "beat\u017f", "a-song-b", "1song", "song1", "תעשה לי דו\"ח",
  "open example.com/page", "open https://example.com", "OPEN HTTPS://EXAMPLE.COM", "פתח את https://a.io", "see https://a.io", "go to a.example.co/x in my browser", "reopen example.com/x", "browsers at example.com/", "visit: foo.bar/", "open example.com", "open example.c/x", "in kesherai's browser http://x", "כנס ל docs.example.org/a", "navigate\u00a0http://x", "open http://\u00a0",
  "screenshot of the page", "Ünïcode éopen", "éclick", "9click", "_click", "-click", "(click)", "אבclick", "My Game", "where is the prefab", "dark mode", "GIF", "3D model", "a3d", "ווינדוס", "el al flight", "youtu.be/x", "what was running", "worktrees", "in parallel", "Uvs", "יו-וי",
  ...words, ...words.map((w) => `x${w}`), ...words.map((w) => `the ${w.toUpperCase()}s`),
];
for (const text of sentences) add("text", text, [groupsByWords(text), asksForMusic(text), asksToCreate(text), asksToBrowse(text)]);
writeGolden("chat-tool-groups", cases);
