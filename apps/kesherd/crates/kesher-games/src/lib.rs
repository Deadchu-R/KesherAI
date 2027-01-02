//! `kesher-games`: the game engine tools (docs/KESHERD.md, stage 6b). They are written over `kesher-core`, which never
//! names this crate: the `kesherd` binary passes [`KesherGames`] to the server.
//!
//! Game engine helpers. [`unity_checks`] looks over a Unity project with Unity closed (K140), [`unreal_checks`]
//! over an Unreal project with the editor closed (K144),
//! [`unreal_install`] finds engines and plugins and puts plugins into projects (K142), [`godot`]
//! runs, checks and edits Godot projects (K145), [`mesh_a`] and [`mesh_b`]
//! change 3D models (K147, K148; [`mesh`] is what they share), [`unity_edit`] writes into Unity projects (K138),
//! [`unity_cli`] drives Unity's command line (K137, in part),
//! [`unreal_tools`] holds Unreal's source and level tools and [`unreal_build`] its status, build and plugin tools (K143, in part), [`unreal_bridge`] speaks to the
//! editor's plugin (K141, in part),
//! [`unity_hub`] and [`unity_fast`] the parts of Unity's fast path that need no running editor (K139, in part),
//! [`unity_read`] and [`unity_live`] Unity's read tools, on the files and through the open Editor (K139, in part),
//! [`web_builds`] a game's web build on the phone, [`projects`] finds projects and scripts and [`checkpoints`]
//! keeps the files before an engine write, [`index`] searches a project (an Unreal asset's kind and parent: [`unreal_assets`]) and [`web_serve`] listens for web builds (K146),
//! [`bp_ops`] changes a saved Blueprint graph (K141, in part), [`vs_ops`] a saved Visual Scripting graph and
//! [`unity_graphs`] keeps those copies and their waiting changes with Unity closed (K137, in part),
//! [`uasset`] reads Unreal package headers (K-G5) and [`unity_scene`] text scenes (K-G6; placed prefabs are expanded by
//! [`unity_prefabs`]).
//! [`engine_find`] lists the editors installed here and [`headless`] runs one with no window, as
//! [`engine_run`] asks (K64, K65).
//! [`editor_link`] is the socket to an open editor [`godot_link`] Godot's side of it (GE3.2)
//! and [`unreal_link`] Unreal's (GE1.3); [`unity_link`] is Unity's line server and [`unity_moves`] the moves queued
//! for it (GE2.3).
//! For the switch (GE5.1, unwired): [`editor_upgrade`] lets an editor onto its socket, [`editor_start`] starts one,
//! [`write_checkpoints`] keeps the files before a write, [`editor_routes`] gives the routes' answers and
//! [`editor_host`] keeps the server's editor links.
//! [`service`] is all of it as the core's interface; [`graph_page`] answers the Visual Scripting page.

pub mod bp_ops;
pub mod blueprint_test;
pub mod engine_find;
pub mod build_run;
pub mod engine_run;
pub mod game_watch;
pub mod game_backups;
pub mod godot_words;
pub mod godot;
pub mod editor_host;
pub mod editor_link;
pub mod editor_routes;
pub mod editor_start;
pub mod editor_upgrade;
pub mod godot_link;
pub mod unreal_link;
mod fast_page;
mod graph_page;
pub mod headless;
pub mod mesh;
pub mod mesh_a;
pub mod mesh_b;
pub mod unity_checks;
pub mod unity_cli;
pub mod unity_edit;
pub mod unity_fast;
pub mod unity_fast_flow;
pub mod unity_graphs;
pub mod unity_hub;
pub mod unity_link;
pub mod unity_moves;
pub mod unity_play;
pub mod figma_umg;
pub mod game_mods;
pub mod game_texture_audit;
pub mod uasset;
pub mod unity_read;
pub mod unity_scene;
pub mod unity_live;
pub mod unity_prefabs;
pub mod unity_turns;
pub mod unity_test;
pub mod web_builds;
pub mod web_serve;
pub mod index;
pub mod unreal_assets;
pub mod checkpoints;
pub mod pbr_flow;
pub mod projects;
pub mod service;
pub use service::KesherGames;
pub mod unreal_checks;
pub mod unreal_install;
pub mod unreal_tools;
pub mod unreal_bridge;
pub mod unreal_headless;
pub mod unreal_sync;
pub mod unreal_build;
pub mod unreal_pages;
pub mod vs_ops;
pub mod write_checkpoints;
pub mod console_log;
pub mod scene_diff_build;
pub mod level_design;
pub mod level_design_tools;
pub mod level_design_tools_2;
