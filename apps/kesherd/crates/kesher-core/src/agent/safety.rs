//! What may flow where (taint.ts), which addresses are public (public-url.ts) and the install commands
//! (system-tools.ts). Change the tables together with the TypeScript.

use crate::json::Value;
use std::net::{Ipv4Addr, Ipv6Addr};

/// Who could have written a value, from least to most doubtful.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Integrity {
    /// KesherAI itself.
    Trusted,
    /// The owner.
    User,
    /// A local tool.
    ToolOutput,
    /// Anyone.
    Web,
}

/// Who may see a value.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Confidentiality {
    /// Anyone.
    Public,
    /// The owner.
    Private,
    /// Not even the chat should pass it on.
    Secret,
}

/// Where a call can send what the chat holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sink {
    /// Off the computer.
    Network,
    /// A file.
    FileWrite,
    /// A command.
    Shell,
    /// The owner's authority.
    Approval,
}

/// The label of a value.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Taint {
    /// Who wrote it.
    pub integrity: Integrity,
    /// Who may see it.
    pub confidentiality: Confidentiality,
}

/// KesherAI's own words.
pub const UNTAINTED: Taint = Taint { integrity: Integrity::Trusted, confidentiality: Confidentiality::Public };

/// The more doubtful and more secret of both.
pub fn join(a: Taint, b: Taint) -> Taint {
    Taint { integrity: a.integrity.max(b.integrity), confidentiality: a.confidentiality.max(b.confidentiality) }
}

/// The less doubtful and less secret of both.
pub fn meet(a: Taint, b: Taint) -> Taint {
    Taint { integrity: a.integrity.min(b.integrity), confidentiality: a.confidentiality.min(b.confidentiality) }
}

/// Whether `a` is at or below `b` in both.
pub fn leq(a: Taint, b: Taint) -> bool {
    a.integrity <= b.integrity && a.confidentiality <= b.confidentiality
}

/// Whether a value with this label may reach the sink.
pub fn can_flow(taint: Taint, sink: Sink) -> bool {
    let (integrity, confidentiality) = match sink {
        Sink::Network => (Integrity::Web, Confidentiality::Public),
        Sink::FileWrite => (Integrity::Web, Confidentiality::Private),
        Sink::Shell => (Integrity::ToolOutput, Confidentiality::Private),
        Sink::Approval => (Integrity::ToolOutput, Confidentiality::Secret),
    };
    taint.integrity <= integrity && taint.confidentiality <= confidentiality
}

/// Each tool's output label and sinks, by group.
type Group = (Integrity, Confidentiality, &'static [Sink], &'static str);

const TOOLS: &[Group] = &[
    (Integrity::ToolOutput, Confidentiality::Private, &[],
     "\
     list_files read_file search code_map find_symbol find_assets view_image read_document search_chats recent_chats read_chat analyze_chat
     search_knowledge docx_open game_find game_texture_audit game_workspace collab_packet_check media_range disk_browse disk_recommend
     disk_media_review disk_dupes commands command_output list_scheduled mini_apps_list computer_screenshot computer_zoom computer_windows
     computer_tree computer_wait computer_cursor_position computer_find unity_status unity_list_scripts unity_read_script unity_console
     unity_scene unity_find_commands unity_performance unity_screenshot unity_inspect_object unity_vfx_read unity_project_check unity_meta_check
     unity_build_scenes_check unity_wait_ready unity_list_graphs unity_read_graph unreal_status unreal_list_source unreal_read_source
     unreal_inspect_level unreal_phone_budget unreal_project_check unreal_niagara_check unreal_plugins unreal_list_graphs unreal_read_graph
     godot_status godot_tree godot_get godot_class_info godot_log godot_capture godot_screenshot godot_project_check level_describe level_check
     uefn_projects material_graph model_bones transcribe_audio companion_status remote_capture_measure"),
    (Integrity::Trusted, Confidentiality::Private, &[],
     "\
     my_screen app_update_status paired_devices_status autonomy_status autonomy_budget_status stale_move_status limit_fallback_status dispatcher_status agent_board_status
     task_sensitivity_status task_review_status logs_status own_network_status processor_status device_target_status schedule_status
     computer_help_status step_permissions_status stuck_stop_status remote_capture_status remote_control_status phone_model_status
     plugin_sandbox_status plugin_update_status provider_usage light_jobs_status lead_status who_waits calculate gemini_batch_status
     gemini_code_status research_reader_status design_canvas_status design_publish_status figma_comments moe_models_status sites_status connector_tools_status connector_compat
     notify_categories_status notifications_digest device_answers_status kesher_doctor check_tools task_board helper_wait travel_watches"),
    (Integrity::Trusted, Confidentiality::Public, &[],
     "\
     set_steps set_timer check_back_later notify_user cancel_scheduled command_stop helper_stop plan_revise game_dev_team_settings change_menu
     open_in_chat translate_text godot_stop watch_notification_test use_skill"),
    (Integrity::User, Confidentiality::Private, &[Sink::Approval],
     "\
     ask_user question_box ask_member computer_use_app offer_install"),
    (Integrity::Trusted, Confidentiality::Private, &[Sink::Approval],
     "\
     change_setting stuck_stop_set remote_capture_set phone_model_set set_task_model manage_tasks schedule_task running_work"),
    (Integrity::Trusted, Confidentiality::Private, &[Sink::FileWrite],
     "\
     remember forget learn_skill worktree_cleanup"),
    (Integrity::Web, Confidentiality::Public, &[Sink::Network],
     "\
     web_search web_fetch fab_search flight_prices stay_search tour_search travel_search_flights travel_search_stays travel_compare
     travel_best_option trip_from_link deep_research"),
    (Integrity::Web, Confidentiality::Public, &[Sink::Network, Sink::FileWrite],
     "\
     download_file fab_open travel_watch"),
    (Integrity::Web, Confidentiality::Public, &[],
     "\
     saved_places"),
    (Integrity::Web, Confidentiality::Private, &[],
     "\
     browser_tabs browser_read browser_screenshot browser_snapshot browser_console browser_network browser_inspect browser_find_visual
     browser_wait browser_record"),
    (Integrity::Web, Confidentiality::Private, &[Sink::Network],
     "\
     browser_open browser_navigate browser_click browser_click_at browser_type browser_hover browser_select browser_scroll browser_press_key
     browser_close_tab browser_dialog browser_network_request browser_emulate browser_try_change gmail_search gmail_read calendar_events
     drive_search drive_read gmail_draft calendar_add_event drive_create_doc drive_upload_file delegate helper_result helper_message
     helper_continue quick_ask quick_large fanout_synthesize split_across_computers engine_agent generate_image generate_video change_look
     make_music make_sound animate_picture make_3d speak_text"),
    (Integrity::Web, Confidentiality::Private, &[Sink::Network, Sink::Shell],
     "\
     browser_eval"),
    (Integrity::Web, Confidentiality::Private, &[Sink::Network, Sink::FileWrite],
     "\
     browser_upload"),
    (Integrity::Trusted, Confidentiality::Public, &[Sink::Network],
     "\
     send_file"),
    (Integrity::ToolOutput, Confidentiality::Private, &[Sink::FileWrite],
     "\
     write_file edit_file docx_save document slides sheet canvas piano_roll roll_midi edit_image effect_image export_image liquify_image
     refine_edge heal_image style_image texture_denoise make_pbr_texture make_ui_sprite model_clean model_collision model_lod model_origin
     model_solidify model_subdivide model_unwrap model_uv sound_align sound_automate sound_effect sound_master video_speed_ramp
     video_ripple_delete video_duck_music video_orient video_crop video_chapters video_trim video_retime mod_new verse_file unity_write_script
     unity_asset_write unity_import_sprite unity_create_pbr_material unity_modify_scene unity_create_gameobject unity_add_component
     unity_probuilder unity_blockout unity_vfx unity_texture_settings unity_change_graph unreal_write_source unreal_apply_material
     unreal_niagara_set_params unreal_niagara_set_scalability unreal_blockout unreal_vfx unreal_change_graph unreal_port_plugin godot_edit
     godot_scene godot_file godot_new_project godot_node_synthesize level_arrange level_move unity_create_project unreal_create_project
     unreal_use_project tune_model design_drive_retry"),
    (Integrity::ToolOutput, Confidentiality::Private, &[Sink::Shell],
     "\
     run_command check_code build_executable run_tests mod_build unity_recompile unity_build unity_command unity_script_eval
     unity_build_and_preview unity_install_platform unreal_compile unreal_python unreal_open_editor unreal_package unreal_test_blueprint
     unreal_play_test godot_connect godot_run_script godot_run android_run_on_phone computer_click computer_type computer_key computer_scroll
     computer_open_app computer_batch computer_invoke computer_set_value computer_focus_window computer_move_window computer_hold_key
     computer_mouse computer_clipboard_write"),
    (Integrity::ToolOutput, Confidentiality::Private, &[Sink::Shell, Sink::Network],
     "\
     install_tool unity_add_package"),
    (Integrity::ToolOutput, Confidentiality::Secret, &[],
     "\
     computer_clipboard_read"),
];

fn known(name: &str) -> Option<(Taint, &'static [Sink])> {
    let group = TOOLS.iter().find(|g| g.3.split_ascii_whitespace().any(|n| n == name))?;
    Some((Taint { integrity: group.0, confidentiality: group.1 }, group.2))
}

/// A tool's labels; an unknown tool is the most doubtful one.
pub fn tool_taint(name: &str) -> (Taint, &'static [Sink]) {
    known(name).unwrap_or((Taint { integrity: Integrity::Web, confidentiality: Confidentiality::Secret }, &[Sink::Network, Sink::FileWrite, Sink::Shell, Sink::Approval]))
}

/// `posix.normalize`, without a trailing slash.
fn normalize(path: &str) -> String {
    let absolute = path.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|p| *p != "..") => {
                parts.pop();
            }
            ".." if absolute => {}
            _ => parts.push(part),
        }
    }
    let joined = parts.join("/");
    if absolute {
        format!("/{joined}")
    } else if joined.is_empty() {
        ".".to_string()
    } else {
        joined
    }
}

/// Whether a path a model gave stays in the folder (by its text; the tools check the real path).
fn inside_folder(root: &str, path: &str) -> bool {
    let norm = |p: &str| p.replace('\\', "/").trim_end_matches('/').to_string();
    let (root, path) = (norm(root), norm(path));
    let drive = path.len() >= 2 && path.as_bytes()[0].is_ascii_alphabetic() && path.as_bytes()[1] == b':';
    if !path[if drive { 2 } else { 0 }..].starts_with('/') {
        return !path.split('/').any(|p| p == "..");
    }
    let real = normalize(&path);
    real == root || real.starts_with(&format!("{root}/"))
}

const FILE_READ_TOOLS: [&str; 8] = ["list_files", "read_file", "search", "code_map", "find_symbol", "view_image", "read_document", "docx_open"];

/// What a call's result adds to the chat's label, if it raises it.
pub fn taint_raised_by(name: &str, input: &Value, workspace: Option<&str>) -> Option<Taint> {
    let out = known(name).map(|k| k.0);
    if out.is_none_or(|t| t.integrity == Integrity::Web) {
        return Some(Taint { integrity: Integrity::Web, confidentiality: out.map_or(Confidentiality::Secret, |t| t.confidentiality) });
    }
    let path = input.get("path").and_then(Value::as_str);
    match (path, workspace) {
        (Some(path), Some(root)) if FILE_READ_TOOLS.contains(&name) && !root.is_empty() && !inside_folder(root, path) => {
            Some(Taint { integrity: Integrity::Web, confidentiality: Confidentiality::Private })
        }
        _ => None,
    }
}

/// Why this write or command needs the owner's approval in a chat that read someone else's words, if it does.
pub fn taint_ask(session: Taint, name: &str, risk: &str, input: &Value, workspace: Option<&str>) -> Option<String> {
    if (risk != "write" && risk != "exec") || can_flow(session, Sink::Shell) {
        return None;
    }
    let sinks = tool_taint(name).1;
    let why = |what: &str| Some(format!("This chat has read content that someone other than you wrote (a web page, mail, or a file from outside the project), so {what} needs your approval."));
    if sinks.contains(&Sink::Shell) {
        return why("running a command");
    }
    if sinks.contains(&Sink::FileWrite) {
        let path = input.get("path").and_then(Value::as_str);
        let inside = matches!((workspace, path), (Some(root), Some(path)) if !root.is_empty() && !path.is_empty() && inside_folder(root, path));
        if !inside {
            return why("writing a file outside the project");
        }
    }
    if sinks.contains(&Sink::Network) {
        return why("sending data out");
    }
    None
}

/// `net.isIP`: 4, 6 or 0. An IPv6 address may carry a zone (`%eth0`).
fn ip_kind(text: &str) -> u8 {
    if text.parse::<Ipv4Addr>().is_ok() {
        4
    } else if text.split_once('%').map_or(text, |(a, zone)| if zone.is_empty() { text } else { a }).parse::<Ipv6Addr>().is_ok() {
        6
    } else {
        0
    }
}

/// Whether an address is this computer's or a private network's.
pub fn private_address(ip: &str) -> bool {
    let a = ip.to_ascii_lowercase();
    match ip_kind(&a) {
        6 => {
            if a == "::" || a == "::1" || ["fc", "fd", "fe8", "fe9", "fea", "feb"].iter().any(|p| a.starts_with(p)) {
                return true;
            }
            let Some(rest) = a.strip_prefix("::ffff:") else { return false };
            if rest.parse::<Ipv4Addr>().is_ok() {
                return private_address(rest);
            }
            let hex = |s: &str| (!s.is_empty() && s.len() <= 4 && s.bytes().all(|b| b.is_ascii_hexdigit())).then(|| u16::from_str_radix(s, 16).ok()).flatten();
            match rest.split_once(':').and_then(|(hi, lo)| Some((hex(hi)?, hex(lo)?))) {
                Some((hi, lo)) => private_address(&format!("{}.{}.{}.{}", hi >> 8, hi & 255, lo >> 8, lo & 255)),
                None => false,
            }
        }
        4 => a.parse::<Ipv4Addr>().is_ok_and(|v4| {
            let [x, y, ..] = v4.octets();
            matches!((x, y), (0 | 10 | 127, _) | (169, 254) | (192, 168) | (172, 16..=31) | (100, 64..=127))
        }),
        _ => false,
    }
}

fn bare(host: &str) -> &str {
    let host = host.strip_prefix('[').unwrap_or(host);
    host.strip_suffix(']').unwrap_or(host)
}

/// Whether a URL's host names this computer or the home network.
pub fn private_host_name(hostname: &str) -> bool {
    let host = bare(hostname).to_lowercase();
    let host = host.strip_suffix('.').unwrap_or(&host);
    if host.is_empty() || host == "localhost" || [".localhost", ".local", ".internal"].iter().any(|s| host.ends_with(s)) {
        return true;
    }
    if ip_kind(host) != 0 {
        return private_address(host);
    }
    !host.contains('.')
}

/// Refuses anything but a public web address. `protocol` is `http:` or `https:`, `hostname` as `URL.hostname` gives
/// it; `resolve` looks a name up (no address: a name that does not resolve is left to the fetch).
pub fn assert_public_url(protocol: &str, hostname: &str, resolve: &dyn Fn(&str) -> Vec<String>) -> Result<(), &'static str> {
    if protocol != "https:" && protocol != "http:" {
        return Err("Only http and https links can be opened.");
    }
    if private_host_name(hostname) {
        return Err("Web tools only open public web pages, not addresses on this computer or the home network.");
    }
    let host = bare(hostname);
    if ip_kind(host) == 0 && resolve(host).iter().any(|ip| private_address(ip)) {
        return Err("Web tools only open public web pages; that name points to this computer or the home network.");
    }
    Ok(())
}

/// The command that installs a tool on `platform` (`process.platform`).
pub fn install_command(name: &str, platform: &str) -> Option<String> {
    // name, winget, brew, apt ("" for none)
    const INSTALLABLE: [[&str; 4]; 11] = [
        ["python", "Python.Python.3.12", "python@3.12", "python3 python3-pip python3-venv"],
        ["java", "Microsoft.OpenJDK.21", "openjdk@21", "openjdk-21-jdk"],
        ["node", "OpenJS.NodeJS.LTS", "node", "nodejs npm"],
        ["git", "Git.Git", "git", "git"],
        ["dotnet", "Microsoft.DotNet.SDK.8", "dotnet", "dotnet-sdk-8.0"],
        ["cmake", "Kitware.CMake", "cmake", "cmake"],
        ["go", "GoLang.Go", "go", "golang"],
        ["rust", "Rustlang.Rustup", "rustup", "rustup"],
        ["github", "GitHub.cli", "gh", "gh"],
        ["ffmpeg", "Gyan.FFmpeg", "ffmpeg", "ffmpeg"],
        ["vscode", "Microsoft.VisualStudioCode", "--cask visual-studio-code", ""],
    ];
    let t = INSTALLABLE.iter().find(|t| t[0] == name)?;
    match platform {
        "win32" => Some(format!("winget install --id {} -e --source winget --accept-package-agreements --accept-source-agreements --disable-interactivity", t[1])),
        "darwin" => Some(format!("brew install {}", t[2])),
        "linux" if !t[3].is_empty() => Some(format!("sudo apt-get install -y {}", t[3])),
        _ => None,
    }
}
