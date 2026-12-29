/**
 * TO1.3 (docs/RUST_TASKS.md): writes the registry's data (`registry/specs.json`, `registry/notes.json` in
 * `kesher-tools`) from the recording `tool-lists.jsonl`: the app's own tool specs and prompt lines. The recording's
 * stand-in tools (their description starts "made-up ") belong to their owners and are left out.
 * Regenerate after the recording changes: `node tools/identity/tool-registry.mjs`.
 */
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../../apps/kesherd/crates/", import.meta.url);
const lines = readFileSync(new URL("kesher-core/tests/fixtures/tool-lists.jsonl", root), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const [{ specs }, ...cases] = lines;

const own = {};
for (const [key, spec] of Object.entries(specs)) {
  if (key.includes("#") || spec.description.startsWith("made-up ")) continue;
  own[key] = spec;
}
// With the specialised agents on, the chat's own copy of an agent-only tool reads "read"; its own risk is "write".
for (const name of ["unity_create_pbr_material", "unity_texture_settings", "unity_vfx", "unity_blockout", "unity_probuilder", "level_arrange", "unreal_apply_material", "unreal_vfx", "unreal_blockout"]) own[name] = { ...own[name], risk: "write" };

/** The one recorded line that starts so. */
const note = (start) => {
  const found = new Set(cases.flatMap((c) => c.notes).filter((n) => n.startsWith(start)));
  if (found.size !== 1) throw new Error(`${found.size} lines start "${start}"`);
  return [...found][0];
};
const starts = {
  edit_image: "edit_image changes", generate_video: "generate_video makes", animate: "animate_picture sets", texture: "For a texture", look: "change_look changes",
  workspace: "game_workspace shows", mod: "Minecraft (Fabric", past_chats: "Past chats:", travel: "Travel:", reader: "Gemini research reader:", usage: "Provider usage:", disk: "Disk:",
  devices: "The user has other computers", check_browser: "KesherAI's browser pane is open", untrusted: "Text from web pages",
  unity_installed: "Unity is installed here", unity_project: "The user's Unity project is", unity_graphs: "unity_list_graphs,", level: "Level design (level_describe", build_research: "Before the first build",
  unreal_closed: "The user's Unreal Editor is closed", unreal_connected: "The user's Unreal Editor is connected", unreal_play: "unreal_play_test runs", unreal_level: "unreal_inspect_level lists",
  godot: "Godot (connected", guest_reading: "This chat is with a guest the owner invited to one shared project. You can", guest_answering: "This chat is with a guest the owner invited to one shared project. Answer",
};
const notes = Object.fromEntries(Object.entries(starts).map(([k, s]) => [k, note(s)]));
// The specialists' lines in `delegate`'s description, as the widest recorded variant has them.
for (const line of specs["delegate#3"].description.split("\n")) {
  const m = /^- (materials|vfx|level): /.exec(line);
  if (m) notes[`agent_${m[1]}`] = line;
}
const guest = (tools) => cases.find((c) => c.guest?.tools === tools).notes.at(-1).replaceAll("Example guest", "{name}");
notes.guest_turn = guest(false);
notes.guest_turn_tools = guest(true);
notes.devices = notes.devices.replace("My devices: Example PC", "My devices: {names}");
notes.unity_project = notes.unity_project.replace("MadeUpGame", "{project}");

for (const [file, data] of [["specs.json", own], ["notes.json", notes]]) writeFileSync(new URL(`kesher-tools/src/registry/${file}`, root), `${JSON.stringify(data, null, 1)}\n`);
console.log(`${Object.keys(own).length} specs, ${Object.keys(notes).length} lines`);
