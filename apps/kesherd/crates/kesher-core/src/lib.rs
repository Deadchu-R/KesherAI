//! `kesher-core`: the library behind `kesherd`, KesherAI's local service (docs/KESHERD.md).
//!
//! Serves the RPC v1 contract in `apps/kesherd/rpc-v1.json` (health, version, status, a folder search, a list of git worktrees, the git state of a work tree, the token counts and titles of Claude Code's sessions, and a heartbeat as an SSE stream or on a WebSocket) on
//! a loopback address only, behind a bearer token read from `KESHERD_TOKEN`. Plain std but for
//! `rusqlite` (the saved state) and ripgrep's `ignore`, `grep-searcher` and `grep-regex` (the code search), and `portable-pty` (the terminals): a hand-written HTTP/1.1 reader that takes one request per connection, and the
//! WebSocket and JSON written by hand.
//!
//! - [`v8_math`]: JavaScript's `Math` functions to the bit, for code whose output must equal the TypeScript's.
//! - [`agent_files`]: the agent's read and list tools and their path roots (library only, no endpoint).
//! - [`agent_rules`]: the agent's command parsing and permission rules (library only, no endpoint).
//! - [`api`]: what a route moved from the app is written against; `port` holds those routes, collected by `build.rs`.
//! - [`net::loopback`]: the HTTP and WebSocket client for programs on this computer only.
//! - [`protocol`]: constants, request heads, JSON bodies, events, responses.
//! - [`appauth`]: the app's checks of a caller, ported (library only, no endpoint).
//! - [`approval_rules`]: the saved "always allow" rules and the log of answered asks (library only, no endpoint).
//! - [`ask_note`]: the safe question line, button labels and one-time codes of ask notifications (library only).
//! - [`chat_checks`]: the evaluators of one finished chat turn (library only, no endpoint).
//! - [`claude_import`]: what Claude Desktop and Claude Code left, found and imported through the host's stores (library only).
//! - [`host_link`]: what a group of kesherd asks of the app, a channel per group.
//! - [`disk_actions`]: the disk manager's automatic cleaning, virtual disks and Windows tasks, through the host (library only).
//! - [`watch_card`]: the approval card of the watch app (library only, no endpoint).
//! - [`phone_push`]: the phone app's notifications, live or by web push (library only, no endpoint).
//! - [`device_small`]: the address link watch, finding another computer and the phone question router (library only).
//! - [`hub_commands`]: the commands of the paired phone and the hub page, and the board snapshot (library only).
//! - [`gemini_small`]: the research model order and the reports and designs of the agent chats (library only).
//! - [`gemini_mega`]: one standing Gemini chat cut into results, and its design boards (library only).
//! - [`night_self_check`]: the night check of the task inbox and its summary (library only, no endpoint).
//! - [`auth`]: loopback-only binding and the bearer token.
//! - [`privacy_small`]: the business policy file and the browser tools' locked fields (library only, no endpoint).
//! - [`git_writes`], [`github_pr`]: the Changes panel's writes and the pull request (library only, no endpoint).
//! - [`privacy_rules`]: what the privacy guard and business mode refuse or hide (library only, no endpoint).
//! - [`claude_sessions`]: Claude Code's session files with their titles (`/v1/claude-sessions`), read-only.
//! - [`code_search`]: the agent's code search, with ripgrep's libraries (`/v1/code-search`).
//! - [`config`]: the command line.
//! - [`games_api`]: what the core asks of the game tools; the binary passes them in.
//! - [`tools_api`]: what the core asks of the agent tools; the binary passes them in.
//! - `endpoints`: one module per endpoint, collected by `build.rs`.
//! - `hash`: SHA-256.
//! - [`git_state`]: what the Changes panel reads from git (`/v1/git-state`), read-only.
//! - [`hub`]: the hub link's sealed envelopes (library only, no endpoint).
//! - [`hub_accept`]: which hub messages may be acted on: recipient, channel, pinned keys, replays, age (library only).
//! - [`line_order`]: the task inbox's line order (`/v1/line-order`), kept in the saved state.
//! - [`terminal`], [`editor_files`], [`ssh`], [`ide`] over [`machine`]: the code page's terminal, files, SSH and editors
//!   (library only, no endpoint).
//! - [`control`]: the safety gate and reviewer in front of the browser and computer tools, and the computer tasks (library only).
//! - [`pty`]: programs in pseudo-terminals (`/v1/pty`, only with `--allow-pty`).
//! - [`log_patterns`]: the smart log reader's patterns of one file (`/v1/log-patterns`), read-only.
//! - [`routing`]: which answer a request gets.
//! - [`runs`]: long work that lives in kesherd, followed by number (`/v1/runs`); [`model_scan`], [`disk_index`], [`big_folders`],
//!   [`dupes`], [`storage_walk`] and [`drive_walk`] are its kinds.
//!   [`dupes`] and [`storage_walk`] are its kinds, and [`download`] (the only one that runs a program).
//! - [`search`]: the text search in a folder (`/v1/folder-search`), the first work moved from the app's server.
//! - [`chat_search`]: the ranking of the search across chats (`/v1/chat-search`), read-only; [`gzip`] reads its big files, [`zip`] opens an archive from outside.
//! - [`sessions_usage`]: the token counts of Claude Code's session files (`/v1/sessions-usage`), read-only.
//! - [`worktrees`]: the list of git worktrees with their status (`/v1/worktrees`), read-only.
//! - [`server`]: the listener and the connection threads, and what `/v1/status` reports.
//! - [`launcher`]: a watchdog that restarts a child process with backoff and stops on a crash loop (started only by
//!   `kesherd --supervise`).
//! - [`state`]: the SQLite file in the data directory (only with `--data-dir` or `KESHERD_DATA_DIR`).
//! - [`web_files`]: the built web files (`/web/…`, only with `--web-dir`).
//! - [`websocket`]: the handshake, frames and messages of `/v1/socket`.
//! - [`video_geometry`]: turning, mirroring and cropping a video clip: FFmpeg filters and drag math (library only, no endpoint).
//! - [`people_chats`]: WhatsApp and Instagram chat exports read, their numbers and slug (library only, no endpoint).
//! - [`code_errors`]: the code editor's compiler errors, answer reading, edit prompt and applying (library only, no endpoint).
// Clippy 1.100 overflows its stack in this one lint on this crate (the compiler aborts); off until a fixed release.
#![allow(clippy::needless_borrows_for_generic_args)]

pub mod json_slices;
pub mod pdf_pages;
pub mod widget_edit;
pub mod zip_write;
pub mod docx_read;
pub mod docx_service;
pub mod docx_write;
pub mod google_tools;
pub mod guest_front;
pub mod pdf_router;
pub mod checkpoint_upkeep;
pub mod access_log;
pub mod answer_language;
pub mod api;
pub mod night_self_check;
pub mod gemini_mega;
pub mod gemini_small;
pub mod hub_commands;
pub mod host_link;
pub mod dev_projects;
pub mod device_small;
pub mod phone_push;
pub mod watch_card;
pub mod agent_files;
pub mod agent_activity;
pub mod agent_labels;
pub mod agent_runtimes;
pub use kesher_base::agent_rules;
use kesher_base::{date, unity_processes};
pub mod agent;
mod chat_export;
pub mod appauth;
pub mod approval_broker;
pub mod approval_answers;
pub mod approval_grants;
pub mod approval_store;
#[cfg(test)]
mod approval_replay_tests;
pub mod approval_rules;
pub mod auth;
pub mod ask_note;
pub mod attach_outline;
pub mod attachment_read;
pub mod helper_report;
pub mod automerge_policy;
/// The browser link (MC2.3).
pub mod browser;
pub mod browser_safety;
pub mod autonomy;
pub mod big_folders;
pub mod builtin_skills;
pub mod capability_gateway;
pub mod chat_checks;
pub mod child_env;
pub mod chat_run_guard;
pub mod chat_schedule;
pub mod chat_stats;
pub mod chat_tool_groups;
pub mod local_time;
pub mod calibrate_bench;
pub mod claude_import;
pub mod claude_sessions;
pub mod clean_spots;
pub mod cluster_nodes;
pub mod own_network;
pub mod cpu_limits;
pub mod cross_origin;
pub mod code_search;
pub mod design_canvas;
pub mod design_drive_ledger;
pub mod design_queue;
mod design_schema;
pub mod design_scenarios;
pub mod commit_batch;
pub mod detach;
pub mod dispatch_runs;
pub mod disk_actions;
pub mod disk_index;
pub mod disk_parsers;
pub mod displays;
pub mod download;
pub mod dupes;
pub mod computer_safety;
pub mod connector_compat;
pub mod config;
pub mod config_keep;
pub mod control;
pub mod control_edit;
pub mod control_policy;
pub mod control_task_rules;
pub mod engine_build_tools;
pub mod engine_build_tools_2;
pub mod engine_proc;
pub mod engine_specialists;
pub mod encoder_bench;
pub mod encoder_pick;
pub mod engine_small;
pub mod engines;
pub mod external_agents;
pub mod lead_chat;
pub mod lead_inbox;
pub mod lead_route;
pub mod lead_session;
pub mod lead_status_tool;
pub mod resume_board;
pub mod resume_sources;
pub mod night_lead_watchdog;
pub mod explore_budget;
pub mod flat_image;
pub mod ffmpeg;
pub mod gemini_batch_tool;
pub mod git_panel;
pub mod git_writes;
pub mod group_lock;
pub mod github_clone;
pub mod github_pr;
pub mod github_watch;
pub mod github_http;
mod endpoints;
pub mod ffmpeg_input;
pub mod game_inspect;
pub mod gate;
pub mod gate_hosts;
pub mod gate_live;
pub mod gate_plan;
pub mod games_api;
pub mod git_reads;
pub mod git_state;
pub mod guard;
pub mod hash;
pub mod helper_model;
pub mod hub;
pub mod hub_accept;
pub mod machine;
pub mod machine_routes;
pub mod terminal;
pub mod terminal_run;
pub mod editor_files;
pub mod ssh;
pub mod ide;
pub mod hub_diag;
pub mod tailscale;
pub mod telegram;
pub mod tailscale_watch;
pub mod journal_parse;
pub mod launcher;
pub mod leak_guard;
pub mod line_order;
mod lsp;
pub mod log_patterns;
pub mod log_search;
pub mod look_pictures;
pub mod mcp;
pub mod oauth;
pub mod mcp_import;
pub mod mcpb_signature;
pub mod memory_store;
pub mod media_export;
pub mod mcp_pin;
pub mod media_prep;
pub mod media_range;
pub mod media_small;
pub mod pages_decks;
pub mod parts_manifest;
pub mod ocr;
pub mod pdfium_fetch;
pub mod perf_stats;
pub mod persona_research;
pub mod personas;
pub mod part_seg;
pub mod playtest_receipt;
pub mod parts_update;
pub mod model_file_rules;
pub mod model_files;
pub mod model_harness;
pub mod lang_detect;
pub mod model_library;
pub mod model_scan;
pub mod model_turn;
mod models_owner;
pub mod net;
pub mod one_list_inputs;
pub use kesher_base::owned;
mod port;
pub use port::{seat_turns, MakeParts};
mod queue;
pub mod plugin_updates;
pub mod protocol;
pub mod provider_small;
pub mod providers;
pub mod model_hosts;
pub mod privacy_small;
pub mod privacy_rules;
pub mod pty;
pub mod route_limits;
pub mod routing;
pub mod runs;
pub mod research_close;
pub mod research_notify;
pub mod research_queue;
pub mod research_tasks;
mod js_exp;
pub mod search;
pub mod server;
pub mod session_host;
pub mod sessions_usage;
pub mod chat_search;
pub mod gzip;
pub mod jpeg;
pub mod zip;
pub mod zip_disk;
pub mod jobs;
pub mod knowledge_host;
pub mod knowledge_index;
mod js_coerce;
mod js_rules;
mod page_address;
pub mod takeover;
pub mod self_work_watchdog;
pub use kesher_base::json;
pub mod tools_api;
pub mod train_runs;
pub mod stremio_history;
pub mod history_files;
pub mod travel_format;
pub mod travel_watches;
pub mod travel_weather;
pub mod voice_runs;
pub mod wake_on_lan;
pub mod youtube_lecture;
pub mod state;
pub mod sympy;
pub mod study_plans;
mod store_files;
pub use store_files::list_folder;
pub mod speakers;
pub mod store;
pub mod settings_load;
pub mod settings_patch;
pub mod settings_schema;
pub mod settings_store;
pub mod sync;
pub mod study_schedule;
pub mod storage_walk;
pub mod drive_walk;
pub mod drive_guard;
pub mod folder_checkpoints;
pub mod task_assign;
pub mod tasks;
pub mod turns;
pub mod uia_script;
mod unity;
mod unreal_plan;
pub mod tool_small;
pub mod web_answers;
pub mod web_files;
pub mod websocket;
pub mod work; pub mod work_list_sync;
pub mod work_routines;
pub mod work_feeder;
pub mod update_drain;
pub mod update_feed;
pub mod worktrees;
pub mod video_chapters;
pub mod video_edit_tools;
pub mod video_geometry;
pub mod video_keys;
pub mod video_lut;
pub mod video_setup;
pub mod video_text;
pub mod video_timeline;
pub mod video_timing;
pub mod video_voice;
pub mod travel_rank;
pub mod travel_saved;
pub mod people_chats;
pub mod fit_print;
pub mod cloud_folders;
pub mod code_errors;
pub mod plugin_deps;
pub mod question_router;
pub mod free_cloud_catalog;
pub mod free_cloud;
pub mod free_cloud_2;
pub mod claude_usage_watch;
pub mod auto_model;
pub mod reroute_offer;
pub mod cooldown_handoff;
pub mod speeds;
pub mod provider_usage_tool;
pub mod roll_midi_tool;
pub mod sound_master_tool;
pub mod live_quiz;
pub mod libraries;
pub mod library_sync;
pub mod owned_file;
pub mod design_publish;
pub mod design_assistant;
pub mod design_cdp;
pub mod design_hub;
pub mod design_render;
pub mod travel_site_read;
pub mod travel_social_video;
pub mod travel_split_search;
pub mod travel_stays;
pub mod travel_tours;
pub mod travel_trip_from_link;
pub mod travel_index;
pub mod travel_flights;
pub mod travel_flights_2;
pub mod connector_updates;
pub mod claude_plugin;
pub mod claude_plugin_store;
pub mod claude_plugin_store_2;
pub mod claude_plugin_routes;
pub mod extension_routes;
pub mod claude_settings_hooks;
pub mod skill_store;
pub mod plugin_agent_hook;
pub mod plugin_store;
pub mod plugin_store_routes;
pub mod skill_routes;
pub mod plugin_update_tool;
pub mod plugin_sandbox_tool;
pub mod plugins;
pub mod mcpb;
pub mod mcpb_2;
pub mod extension_sandbox;
pub use kesher_base::v8_math;

pub use kesher_base::{record, string_union};
pub use auth::{check_bind, read_token, token_ok};
pub use config::{parse_args, Command, Config, USAGE};
pub use protocol::{
    error_body, health_json, heartbeat_json, hello_json, json_response, parse_request, sse_event, status_json, version_json, Request, DATA_DIR_ENV,
    DEFAULT_HEARTBEAT_SECS, DEFAULT_PORT, MAX_CONNECTIONS, MAX_HEAD, MIN_TOKEN_LEN, NAME, PORT_ENV, RPC, SPEC, TOKEN_ENV, VERSION,
};
pub use routing::{route, Endpoint, Reply};
pub use server::{handle, serve, serve_with, ServiceStatus};
pub use state::{StateError, StateStore};
pub mod pre_search;
pub mod claim_list;
pub mod work_feeder_2;
pub mod autonomy_budget_tools;
pub mod worktree_safety;
pub mod eta_log;
pub mod routines;
pub mod routines_2;
pub mod batch_runner;
pub mod background_texts;
pub mod autonomy_2;
pub mod sound_automate_tool;
pub mod material_graph_tool;
pub mod bg_remove;
pub mod download_slots;
pub mod sheets;
pub mod fast_download;
pub mod gemini_reader;
pub mod gemini_reader_2;
pub mod gemini_reader_3;
pub mod gemini_reader_4;
pub mod gemini_reader_5;
pub mod gemini_reader_6;
pub mod gemini_reader_7;
pub mod gemini_reader_agents;
pub mod gemini_reader_designs;
pub mod gemini_reader_files;
pub mod gemini_reader_marks;
pub mod gemini_reader_mega_state;
pub mod gemini_reader_outbox;
pub mod gemini_reader_prompts;
pub mod gemini_reader_refill;
pub mod gemini_reader_repair;
pub mod gemini_reader_save;
pub mod gemini_reader_state;
pub mod gemini_reader_tab;
pub mod gemini_reader_pick;
pub mod gemini_reader_read;
pub mod gemini_reader_run;
pub mod gemini_reader_timer;
pub mod gemini_batch;
pub mod gemini_batch_2;
pub mod gemini_batch_build;
pub mod deep_research;
pub mod research_adopt;
pub mod research_refill;
pub mod engine_agent;
pub mod engine_agent_evals;
pub mod human_yield;
pub mod pc_boost;
pub mod calibrate;
pub mod light_model;
pub mod vision_bench;
pub mod watchdog_model;
pub mod sympy_parse;
pub mod semantic;
pub mod phone_model_use;
pub mod next_due;
pub mod chat_timers;
pub mod ideas_audio;
pub mod idea_edit;
pub mod idea_note;
pub mod journal_capture_step;
pub mod idea_store;
pub mod journal_summarize;
pub mod journal_search;
pub mod idea_process;
pub mod docs_store;
pub mod mini_app_store;
pub mod kesher_spec_store;
pub mod travel_find_places;
pub mod travel_flight_sites;
pub mod travel_ils;
pub mod gif;
pub mod tasks_sync;
pub mod tasks_sync_2;
pub mod lazy_deps;
pub mod dep_install;
pub mod install_when_free;
pub mod known_issues;
pub mod math_evals;
pub mod training_runner;
pub mod comfy_smoke;
pub mod git_blobs;
pub mod travel_amadeus;
pub mod travel_best_run;
pub mod update_guard;
pub mod fab_tools;
pub mod idea_clean;
pub mod journal_capture;
pub mod journal_meetings;
pub mod journal_forget;
pub mod replace_file;
pub mod speeds_disk;
pub mod travel_files_disk;
pub mod travel_saved_disk;
pub mod dispatch_runs_disk;
pub mod chat_timers_disk;
pub mod agent_labels_disk;
pub mod builtin_skills_disk;
pub mod gemini_batch_store;
pub mod gemini_reader_disk;
pub mod chat_timers_clock;
pub mod task_assign_zone;
pub mod travel_watches_grammar;
pub mod estimate_performance;
pub mod local_model_rows;
pub mod model_scan_answer;
pub mod journal_entities;
pub mod batch_rules;
pub mod gemini_batch_entries;
pub mod whisper_detect;
pub mod gemini_batch_answers;
pub mod timer_answers;
pub mod study_plan_answers;
pub mod travel_saved_answers;
pub mod gemini_reader_lists;
pub mod research_search;
pub mod notify;
