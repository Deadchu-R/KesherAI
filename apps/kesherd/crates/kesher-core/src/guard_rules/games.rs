//! Game engine links.

use crate::guard::{Group, FOLDER, PROJECT, Src::{Body, Found, Header, Inside}};

pub(super) static GROUP: Group = Group {
    owns: &[
        "/v1/game-engines",
        "/v1/unity-graphs",
        "/v1/unity-fast",
        "/api/games",
        "/api/unity",
        "/api/unreal",
        "/api/godot",
        "/api/engine-plugins",
    ],
    rules: &[
        // The Visual Scripting page with Unity closed (K137): the project folder; the graph path is inside it and is only
        // ever joined under `Assets/` without `..`.
        ("POST", "/v1/unity-graphs", &[Body("folder")]),
        // Unity's fast path (K139): the project whose scripts are read, and the parent and home a new project looks at.
        ("POST", "/v1/unity-fast", &[Body("project"), Body("parent"), Body("home")]),
        // Engines installed here: kesherd looks in its own places.
        ("GET", "/v1/game-engines", &[]),
        // Who holds the game links (`port/games_owner.rs`, GE5.1): the request names no path but the app's data folder,
        // which is checked on every request.
        ("GET", "/api/games/owner", &[]),
        ("POST", "/api/games/owner", &[]),
        // The connected Godot editor (`port/games_live.rs`): the request names no path.
        ("GET", "/api/godot", &[]),
        ("GET", "/api/godot/tree", &[]),
        ("GET", "/api/godot/log", &[]),
        ("GET", "/api/godot/screenshot", &[]),
        ("POST", "/api/godot/play", &[]),
        ("GET", "/api/games/checkpoints", &[FOLDER]),
        ("GET", "/api/games/source/files", &[FOLDER]),
        ("GET", "/api/games/search", &[FOLDER]),
        ("GET", "/api/games/source/definition", &[FOLDER]),
        ("GET", "/api/games/night/:id/log", &[Header("x-kesher-log")]),
        ("GET", "/api/games/inspect", &[FOLDER, Inside("", "path")]),
        ("GET", "/api/games/inspect/files", &[FOLDER]),
        ("GET", "/api/games/found", &[Found]),
        ("GET", "/api/unreal/projects", &[Found]),
        ("GET", "/api/unity/scripts", &[FOLDER]),
        ("GET", "/api/unity/scene", &[PROJECT, Inside("project", "scene")]),
        ("GET", "/api/unity/asset", &[PROJECT, Inside("project", "path")]),
        ("GET", "/api/godot/scene", &[PROJECT]),
        ("GET", "/api/godot/asset", &[PROJECT]),
        ("GET", "/api/godot/scenes", &[PROJECT]),
        ("GET", "/api/unity/scenes", &[PROJECT]),
        ("GET", "/api/unreal/log", &[PROJECT]),
        ("GET", "/api/unreal/source/files", &[PROJECT]),
        ("GET", "/api/unreal/source/file", &[PROJECT]),
        ("GET", "/api/unreal/levels", &[PROJECT]),
        ("GET", "/api/unreal/play-tests", &[PROJECT]),
        ("GET", "/api/unreal/play-tests/stub", &[PROJECT]),
        // Conversion (`port/engine_conversion.rs`): the project is the folder a converted plugin is removed from.
        ("POST", "/api/engine-plugins/converted/revert", &[FOLDER]),
    ],
    runs: &[
        ("godot-script", &["project"]),
        ("unreal-headless", &["project"]),
        // Also writes a night build, see `may_build`.
        ("game-build", &["project"]),
    ],
};
