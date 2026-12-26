import { posix } from "node:path";

/**
 * The two-axis taint lattice and the tool classification registry (r-20261205-142). A model only: nothing in the
 * agent loop reads it yet, and no current behavior changes. Later work tracks the taint of what is in a turn's context
 * and asks {@link canFlow} before a sink runs.
 *
 * Two axes, each a total order:
 * - integrity (who wrote it, most to least trusted): `trusted` (KesherAI itself) > `user` (the owner's own words) >
 *   `tool-output` (the owner's files, apps and tools) > `web` (anything a third party wrote: pages, mail, other models).
 * - confidentiality (who may see it, least to most): `public` < `private` (the owner's data) < `secret` (passwords,
 *   keys, the clipboard).
 *
 * Mixing data (join) keeps the lowest integrity and the highest confidentiality: a sentence built from a web page and
 * a private file is `web` and `private`. The meet is the opposite.
 *
 * Every tool the code defines is in {@link TOOL_TAINT}: the taint its output carries (the usual worst case for that
 * tool, before any per-call refinement) and the sinks it is. taint.test.ts scans the sources, so a new tool fails the
 * test until it is classified here (like LOAD_KIND_CLASS in packages/core/src/load-rules.ts).
 */

/** Who wrote the data, most trusted first. */
export const INTEGRITY = ["trusted", "user", "tool-output", "web"] as const;
/** One step of the integrity axis. */
export type Integrity = (typeof INTEGRITY)[number];

/** Who may see the data, least restricted first. */
export const CONFIDENTIALITY = ["public", "private", "secret"] as const;
/** One step of the confidentiality axis. */
export type Confidentiality = (typeof CONFIDENTIALITY)[number];

/** A point in the lattice. */
export interface Taint {
  integrity: Integrity;
  confidentiality: Confidentiality;
}

/**
 * Where data can do harm:
 * - `network`: it leaves the computer (a request, a mail, a cloud model, an upload).
 * - `file-write`: it is written to (or deleted from) the disk.
 * - `shell`: it runs (a command, a script, an engine's code, input to a desktop app).
 * - `approval`: it acts with the owner's authority (asks them, grants itself something, changes KesherAI's settings).
 */
export const SINKS = ["network", "file-write", "shell", "approval"] as const;
/** One sink. */
export type Sink = (typeof SINKS)[number];

/** How a tool is classified: the taint of its output, and the sinks it is. */
export interface ToolTaint {
  output: Taint;
  sinks: readonly Sink[];
}

/** The bottom of the lattice: KesherAI's own public text. */
export const UNTAINTED: Taint = { integrity: "trusted", confidentiality: "public" };

const rankI = (i: Integrity): number => INTEGRITY.indexOf(i);
const rankC = (c: Confidentiality): number => CONFIDENTIALITY.indexOf(c);

/**
 * The least upper bound: data made from both (lowest integrity, highest confidentiality).
 *
 * @param a - One taint.
 * @param b - The other.
 */
export function join(a: Taint, b: Taint): Taint {
  return {
    integrity: rankI(a.integrity) >= rankI(b.integrity) ? a.integrity : b.integrity,
    confidentiality: rankC(a.confidentiality) >= rankC(b.confidentiality) ? a.confidentiality : b.confidentiality,
  };
}

/**
 * The greatest lower bound (highest integrity, lowest confidentiality).
 *
 * @param a - One taint.
 * @param b - The other.
 */
export function meet(a: Taint, b: Taint): Taint {
  return {
    integrity: rankI(a.integrity) <= rankI(b.integrity) ? a.integrity : b.integrity,
    confidentiality: rankC(a.confidentiality) <= rankC(b.confidentiality) ? a.confidentiality : b.confidentiality,
  };
}

/**
 * Whether `a` is at or below `b` in the lattice (b is at least as tainted on both axes).
 *
 * @param a - The lower taint.
 * @param b - The upper taint.
 */
export function leq(a: Taint, b: Taint): boolean {
  return rankI(a.integrity) <= rankI(b.integrity) && rankC(a.confidentiality) <= rankC(b.confidentiality);
}

/**
 * The join of many taints ({@link UNTAINTED} for none).
 *
 * @param list - The taints.
 */
export function joinAll(list: readonly Taint[]): Taint {
  return list.reduce(join, UNTAINTED);
}

/**
 * What each sink accepts: the least integrity that may drive it, and the most confidential data that may reach it.
 * - network: only public data leaves; any author (a web page may say which page to open next).
 * - file-write: no secrets on the disk; any author (saving a downloaded page is normal).
 * - shell: no web-written commands (prompt injection becoming code); no secrets on a command line.
 * - approval: nothing a third party wrote may speak with the owner's authority; secrets may be shown to the owner.
 */
export const SINK_RULES: Readonly<Record<Sink, { minIntegrity: Integrity; maxConfidentiality: Confidentiality }>> = {
  network: { minIntegrity: "web", maxConfidentiality: "public" },
  "file-write": { minIntegrity: "web", maxConfidentiality: "private" },
  shell: { minIntegrity: "tool-output", maxConfidentiality: "private" },
  approval: { minIntegrity: "tool-output", maxConfidentiality: "secret" },
};

/**
 * Whether data with this taint may reach a sink. Pure.
 *
 * @param taint - The data's taint (the join of what it was made from).
 * @param sink - Where it would go.
 */
export function canFlow(taint: Taint, sink: Sink): boolean {
  const r = SINK_RULES[sink];
  return rankI(taint.integrity) <= rankI(r.minIntegrity) && rankC(taint.confidentiality) <= rankC(r.maxConfidentiality);
}

// Output labels, by who wrote the output and who may see it.
/** KesherAI's own confirmation or card ("Timer set", a settings card). */
const ACK: Taint = { integrity: "trusted", confidentiality: "public" };
/** KesherAI's own report about the owner's setup (status, usage, settings). */
const OWN: Taint = { integrity: "trusted", confidentiality: "private" };
/** The owner's own answer. */
const USER: Taint = { integrity: "user", confidentiality: "private" };
/** The owner's files, apps, engines and tools. */
const LOCAL: Taint = { integrity: "tool-output", confidentiality: "private" };
/** Public web content. */
const WEB: Taint = { integrity: "web", confidentiality: "public" };
/** Content a third party wrote that only the owner can see (a signed-in page, mail, another model's answer). */
const WEB_PRIVATE: Taint = { integrity: "web", confidentiality: "private" };
/** May hold a password or key. */
const SECRET: Taint = { integrity: "tool-output", confidentiality: "secret" };

const N = "network" as const;
const F = "file-write" as const;
const S = "shell" as const;
const A = "approval" as const;

/** Builds the registry from groups: the same class for each listed tool. */
function group(out: Taint, sinks: readonly Sink[], names: readonly string[]): Array<[string, ToolTaint]> {
  return names.map((n) => [n, { output: out, sinks }]);
}

/** Every tool KesherAI defines with its class, in groups (a name must be in one group only: the test checks). */
export const TOOL_TAINT_LIST: ReadonlyArray<readonly [string, ToolTaint]> = [
  // Reading the owner's files, code, chats and apps.
  ...group(LOCAL, [], [
    "list_files", "read_file", "search", "code_map", "find_symbol", "find_assets", "view_image", "read_document",
    "search_chats", "recent_chats", "read_chat", "analyze_chat", "search_knowledge", "docx_open", "game_find",
    "game_texture_audit", "game_workspace", "collab_packet_check", "media_range", "disk_browse", "disk_recommend",
    "disk_media_review", "disk_dupes", "commands", "command_output", "list_scheduled", "mini_apps_list",
    "computer_screenshot", "computer_zoom", "computer_windows", "computer_tree", "computer_wait", "computer_cursor_position",
    "computer_find", "unity_status", "unity_list_scripts", "unity_read_script", "unity_console", "unity_scene",
    "unity_find_commands", "unity_performance", "unity_screenshot", "unity_inspect_object", "unity_vfx_read",
    "unity_project_check", "unity_meta_check", "unity_build_scenes_check", "unity_wait_ready", "unity_list_graphs",
    "unity_read_graph", "unreal_status", "unreal_list_source", "unreal_read_source", "unreal_inspect_level",
    "unreal_phone_budget", "unreal_project_check", "unreal_niagara_check", "unreal_plugins", "unreal_list_graphs",
    "unreal_read_graph", "godot_status", "godot_tree", "godot_get", "godot_class_info", "godot_log", "godot_capture",
    "godot_screenshot", "godot_project_check", "level_describe", "level_check", "uefn_projects", "material_graph",
    "model_bones", "transcribe_audio", "companion_status", "remote_capture_measure",
  ]),
  // KesherAI's own reports about its state and the owner's setup.
  ...group(OWN, [], [
    "my_screen", "app_update_status", "paired_devices_status", "autonomy_status", "autonomy_budget_status", "stale_move_status", "limit_fallback_status",
    "dispatcher_status", "agent_board_status", "task_sensitivity_status", "task_review_status", "logs_status",
    "own_network_status", "processor_status", "device_target_status", "schedule_status", "computer_help_status",
    "step_permissions_status", "stuck_stop_status", "remote_capture_status", "remote_control_status", "phone_model_status",
    "plugin_sandbox_status", "plugin_update_status", "provider_usage", "light_jobs_status", "lead_status", "who_waits", "calculate",
    "gemini_batch_status", "gemini_code_status", "research_reader_status", "design_canvas_status",
    "design_publish_status", "figma_comments", "moe_models_status", "sites_status", "connector_tools_status", "connector_compat", "notify_categories_status",
    "notifications_digest", "device_answers_status", "kesher_doctor", "check_tools", "task_board", "helper_wait",
  ]),
  // KesherAI's own confirmations and cards, no sink.
  ...group(ACK, [], [
    "set_steps", "set_timer", "check_back_later", "notify_user", "cancel_scheduled", "command_stop", "helper_stop",
    "plan_revise", "game_dev_team_settings", "change_menu", "open_in_chat", "translate_text", "godot_stop",
    "watch_notification_test", "use_skill",
  ]),
  // The owner's answer, asked with their authority.
  ...group(USER, [A], ["ask_user", "question_box", "ask_member", "computer_use_app", "offer_install"]),
  // KesherAI's settings and grants: the owner's authority.
  ...group(OWN, [A], ["change_setting", "stuck_stop_set", "remote_capture_set", "phone_model_set", "set_task_model", "manage_tasks", "schedule_task", "running_work"]),
  // KesherAI's own memory (a file).
  ...group(OWN, [F], ["remember", "forget", "learn_skill", "worktree_cleanup"]),
  // Public web: the query leaves the computer, the answer is third-party text.
  ...group(WEB, [N], [
    "web_search", "web_fetch", "fab_search", "flight_prices", "stay_search", "tour_search", "travel_search_flights",
    "travel_search_stays", "travel_compare", "travel_best_option", "trip_from_link", "deep_research",
  ]),
  ...group(WEB, [N, F], ["download_file", "fab_open", "travel_watch"]),
  // Places saved from shared posts: kept here, but the words are third-party text.
  ...group(WEB, [], ["saved_places"]),
  ...group(OWN, [], ["travel_watches"]),
  // The browser: signed-in pages are third-party text only the owner can see; acting sends to the site.
  ...group(WEB_PRIVATE, [], ["browser_tabs", "browser_read", "browser_screenshot", "browser_snapshot", "browser_console", "browser_network", "browser_inspect", "browser_find_visual", "browser_wait", "browser_record"]),
  ...group(WEB_PRIVATE, [N], [
    "browser_open", "browser_navigate", "browser_click", "browser_click_at", "browser_type", "browser_hover",
    "browser_select", "browser_scroll", "browser_press_key", "browser_close_tab", "browser_dialog",
    "browser_network_request", "browser_emulate", "browser_try_change",
  ]),
  ...group(WEB_PRIVATE, [N, S], ["browser_eval"]),
  ...group(WEB_PRIVATE, [N, F], ["browser_upload"]),
  // Google: mail and files are third-party text; drafts, events and uploads leave the computer.
  ...group(WEB_PRIVATE, [N], ["gmail_search", "gmail_read", "calendar_events", "drive_search", "drive_read", "gmail_draft", "calendar_add_event", "drive_create_doc", "drive_upload_file"]),
  // Other models (cloud or another computer): the request leaves, the answer is another model's text.
  ...group(WEB_PRIVATE, [N], [
    "delegate", "helper_result", "helper_message", "helper_continue", "quick_ask", "quick_large", "fanout_synthesize",
    "split_across_computers", "engine_agent", "generate_image", "generate_video", "change_look", "make_music",
    "make_sound", "animate_picture", "make_3d", "speak_text",
  ]),
  // Sends a file to the owner's chat and phone.
  ...group(ACK, [N], ["send_file"]),
  // Writing the owner's files and documents.
  ...group(LOCAL, [F], [
    "write_file", "edit_file", "docx_save", "document", "slides", "sheet", "canvas", "piano_roll", "roll_midi",
    "edit_image", "effect_image", "export_image", "liquify_image", "refine_edge", "heal_image", "style_image",
    "texture_denoise", "make_pbr_texture", "make_ui_sprite", "model_clean", "model_collision", "model_lod",
    "model_origin", "model_solidify", "model_subdivide", "model_unwrap", "model_uv", "sound_align", "sound_automate",
    "sound_effect", "sound_master", "video_speed_ramp", "video_ripple_delete", "video_duck_music", "video_orient",
    "video_crop", "video_chapters", "video_trim", "video_retime", "mod_new", "verse_file", "unity_write_script",
    "unity_asset_write", "unity_import_sprite", "unity_create_pbr_material", "unity_modify_scene",
    "unity_create_gameobject", "unity_add_component", "unity_probuilder", "unity_blockout", "unity_vfx",
    "unity_texture_settings", "unity_change_graph", "unreal_write_source", "unreal_apply_material",
    "unreal_niagara_set_params", "unreal_niagara_set_scalability", "unreal_blockout", "unreal_vfx",
    "unreal_change_graph", "unreal_port_plugin", "godot_edit", "godot_scene", "godot_file", "godot_new_project",
    "godot_node_synthesize", "level_arrange", "level_move", "unity_create_project", "unreal_create_project",
    "unreal_use_project", "tune_model", "design_drive_retry",
  ]),
  // Running code: commands, builds, engine scripts, and input to desktop apps.
  ...group(LOCAL, [S], [
    "run_command", "check_code", "build_executable", "run_tests", "mod_build", "unity_recompile", "unity_build",
    "unity_command", "unity_script_eval", "unity_build_and_preview", "unity_install_platform", "unreal_compile",
    "unreal_python", "unreal_open_editor", "unreal_package", "unreal_test_blueprint", "unreal_play_test",
    "godot_connect", "godot_run_script", "godot_run", "android_run_on_phone", "computer_click", "computer_type",
    "computer_key", "computer_scroll", "computer_open_app", "computer_batch", "computer_invoke", "computer_set_value",
    "computer_focus_window", "computer_move_window", "computer_hold_key", "computer_mouse", "computer_clipboard_write",
  ]),
  ...group(LOCAL, [S, N], ["install_tool", "unity_add_package"]),
  // The clipboard may hold a password.
  ...group(SECRET, [], ["computer_clipboard_read"]),
];

/** Every tool KesherAI defines, by name: the taint of its output and the sinks it is. */
export const TOOL_TAINT: Readonly<Record<string, ToolTaint>> = Object.fromEntries(TOOL_TAINT_LIST);

/**
 * The class of a tool by name. A tool the registry does not know (an MCP or plugin tool) is treated as the worst
 * case: third-party output that may be secret, and every sink.
 *
 * @param name - The tool's name.
 */
export function toolTaint(name: string): ToolTaint {
  return TOOL_TAINT[name] ?? { output: { integrity: "web", confidentiality: "secret" }, sinks: SINKS };
}

/** File tools that read from a path: outside the project folder their output is not the owner's project. */
const FILE_READ_TOOLS = new Set(["list_files", "read_file", "search", "code_map", "find_symbol", "view_image", "read_document", "docx_open"]);

/** Whether `path` is inside `root` (both resolved; a relative path is taken as inside, the file tools resolve it there). */
function insideFolder(root: string, path: string): boolean {
  const norm = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const r = norm(root);
  const p = norm(path);
  if (!/^([a-zA-Z]:)?\//.test(p)) return !p.split("/").includes("..");
  // `..` is resolved first: `/proj/../etc` starts with the project's path but is not in it.
  const real = posix.normalize(p);
  return real === r || real.startsWith(`${r}/`);
}

/**
 * The taint a finished tool call adds to the session (wiring of r-20261205-142). Only the integrity axis is used: a
 * result a third party wrote (the web, mail, another model) or a file from outside the project is `web`. Everything
 * else adds nothing, so the session only ever gets more tainted, never less.
 *
 * @param name - The tool's name.
 * @param input - The call's input (its `path` decides for file tools).
 * @param workspace - The project folder.
 * @returns The taint to join into the session's, or undefined for none.
 */
export function taintRaisedBy(name: string, input: Record<string, unknown>, workspace: string | undefined): Taint | undefined {
  const known = TOOL_TAINT[name];
  if (!known || known.output.integrity === "web") return { integrity: "web", confidentiality: known?.output.confidentiality ?? "secret" };
  if (FILE_READ_TOOLS.has(name) && typeof input.path === "string" && workspace && !insideFolder(workspace, input.path)) {
    return { integrity: "web", confidentiality: "private" };
  }
  return undefined;
}

/**
 * The question to ask when a tainted session is about to do something sensitive, or undefined. Used only to ask
 * MORE: a verdict that already asks or denies is never loosened by it. A `read` or `safe` tool never asks; a shell
 * tool, a write outside the project, and a changing tool that sends data out do.
 *
 * @param session - The session's taint so far.
 * @param name - The tool's name.
 * @param risk - The tool's risk.
 * @param input - The call's input.
 * @param workspace - The project folder.
 */
export function taintAsk(session: Taint, name: string, risk: string, input: Record<string, unknown>, workspace: string | undefined): string | undefined {
  if (risk !== "write" && risk !== "exec") return undefined;
  const sinks = toolTaint(name).sinks;
  const why = (what: string): string => `This chat has read content that someone other than you wrote (a web page, mail, or a file from outside the project), so ${what} needs your approval.`;
  if (sinks.includes("shell") && !canFlow(session, "shell")) return why("running a command");
  if (sinks.includes("file-write") && !canFlow(session, "shell")) {
    const path = typeof input.path === "string" ? input.path : undefined;
    if (!workspace || !path || !insideFolder(workspace, path)) return why("writing a file outside the project");
  }
  if (sinks.includes("network") && !canFlow(session, "shell")) return why("sending data out");
  return undefined;
}
