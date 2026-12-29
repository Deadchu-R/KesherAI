//! What a request may name (docs/KESHERD.md, "What a request may name"). The token proves who asks, not what may be
//! read: kesherd itself decides that, before a route runs, from two things no request can change. Its own start gives
//! the app's data folder (`--data-dir` / `KESHERD_DATA_DIR`), and the app writes [`ROOTS_FILE`] there, which kesherd only
//! reads: the folders of its projects, chats, models and games. A request outside them is declined, so the app does the
//! work itself with its own checks. No data folder, no file or a bad one: everything that takes a path is declined.
//!
//! [`RULES`] says for every route what in its request is a path; a route that is not listed is declined, and the tests
//! fail until it is.

use std::ffi::OsString;
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Component, Path, PathBuf};

use crate::json::Value as Json;
use crate::protocol::{self, Request};

/// The file in the app's data folder that names what may be read, written by the app:
/// `{"roots": [full paths], "sessions": [Claude Code's folders]}`. No route of kesherd writes it.
pub const ROOTS_FILE: &str = "kesherd-roots.json";
const MAX_ROOTS_FILE: u64 = 1024 * 1024;
const MAX_ROOTS: usize = 2000;

/// Where one path of a request is.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Src {
    /// A query value: a folder or a file.
    Query(&'static str),
    /// A percent-encoded header.
    Header(&'static str),
    /// A member of the JSON body; `.` goes into an object, `*` into every item of a list.
    Body(&'static str),
    /// A query value with one path a line.
    Lines(&'static str),
    /// A git work tree in the query: its repository's top folder must be allowed too.
    Repo(&'static str),
    /// Claude Code's folder in the query: only one of the file's `sessions`.
    Sessions(&'static str),
    /// A relative path (the query `1`) inside the project of the query `0`, or of `x-kesher-folder` when `0` is empty.
    Inside(&'static str, &'static str),
    /// `x-kesher-projects`: the home folders must be the real ones, the known projects allowed.
    Found,
    /// The body of `POST /v1/runs`, by its `kind`.
    Run,
}

use Src::{Body, Found, Header, Inside, Lines, Query, Repo, Run, Sessions};

const FOLDER: Src = Header("x-kesher-folder");
const PROJECT: Src = Query("project");

/// Every route and endpoint: method, path pattern and the paths its request names (none for most). `x-kesher-data` is
/// checked on every request and is not listed. `GET /v1/pty` runs any program (only with `--allow-pty`), so a check of
/// its folder would guard nothing.
const RULES: &[(&str, &str, &[Src])] = &[
    ("GET", "/v1/health", &[]),
    ("GET", "/v1/version", &[]),
    ("GET", "/v1/status", &[]),
    ("GET", "/v1/events", &[]),
    ("GET", "/v1/socket", &[]),
    ("GET", "/v1/pty", &[]),
    ("GET", "/v1/line-order", &[]),
    ("POST", "/v1/line-order", &[]),
    ("GET", "/v1/runs", &[]),
    // The C# language server (`lsp.rs`): only its start names a path, and it is the folder the server runs in.
    ("POST", "/v1/lsp/open", &[Body("project")]),
    ("POST", "/v1/lsp/send", &[]),
    ("GET", "/v1/lsp/messages", &[]),
    ("POST", "/v1/lsp/close", &[]),
    // The Visual Scripting page with Unity closed (K137): the project folder; the graph path is inside it and is only
    // ever joined under `Assets/` without `..`.
    ("POST", "/v1/unity-graphs", &[Body("folder")]),
    // Unity's fast path (K139): the project whose scripts are read, and the parent and home a new project looks at.
    ("POST", "/v1/unity-fast", &[Body("project"), Body("parent"), Body("home")]),
    // A chat turn's loop: a port on this computer, limits and tool names. No path is taken or read.
    ("POST", "/v1/turns", &[]),
    ("POST", "/v1/turns/next", &[]),
    ("POST", "/v1/turns/cancel", &[]),
    // The hosted chats (`port/sessions.rs`): a chat id, never a path; the files are the app's own data folder's.
    ("GET", "/v1/sessions", &[]),
    ("POST", "/v1/sessions/:id", &[]),
    ("POST", "/v1/sessions/:id/command", &[]),
    ("POST", "/v1/sessions/:id/next", &[]),
    ("DELETE", "/v1/sessions/:id", &[]),
    ("POST", "/v1/runs", &[Run]),
    ("POST", "/v1/runs/cancel", &[]),
    // The engine's programs: the paths are inside `args`, and `engine_proc` asks `readable` for each.
    ("GET", "/v1/engine", &[]),
    ("POST", "/v1/engine", &[]),
    ("POST", "/v1/engine/stop", &[]),
    // The download list. A destination in a request is only kept as text; the queue itself asks `may_queue` before it
    // writes one, and leaves every other to the app.
    ("POST", "/v1/downloads", &[]),
    // The models-per-job card: facts in, rows out; no path is taken or read.
    ("POST", "/v1/model-jobs", &[]),
    // Engines installed here: kesherd looks in its own places.
    ("GET", "/v1/game-engines", &[]),
    ("GET", "/v1/folder-search", &[Query("root")]),
    ("GET", "/v1/code-search", &[Query("root")]),
    ("GET", "/v1/code-intel", &[Query("root"), Query("under")]),
    ("GET", "/v1/git-state", &[Repo("repo")]),
    ("GET", "/v1/git-diff", &[Repo("repo")]),
    ("GET", "/v1/git-branches", &[Repo("repo")]),
    ("GET", "/v1/worktrees", &[Repo("repo"), Lines("roots")]),
    ("GET", "/v1/chat-search", &[Query("dir")]),
    ("GET", "/v1/log-patterns", &[Query("file")]),
    ("GET", "/v1/claude-sessions", &[Sessions("dir")]),
    ("GET", "/v1/sessions-usage", &[Sessions("dir")]),
    ("GET", "/api/conversations/:id/files", &[FOLDER]),
    ("GET", "/api/conversations/:id/files/download", &[FOLDER]),
    ("GET", "/api/conversations/:id/files/preview", &[FOLDER]),
    // K36: the session's worktree folder; the two reads of code environments look `folder` up in `config.json` only.
    ("GET", "/api/conversations/:id/worktree", &[FOLDER]),
    // A run's diff: the chat's folder; the run's files are asked of `readable` one by one.
    ("GET", "/api/conversations/:id/runs/:run/diff", &[FOLDER]),
    ("GET", "/api/code-environments", &[]),
    ("GET", "/api/code-environment", &[]),
    ("GET", "/api/games/checkpoints", &[FOLDER]),
    ("GET", "/api/games/source/files", &[FOLDER]),
    ("GET", "/api/games/search", &[FOLDER]),
    ("GET", "/api/games/source/definition", &[FOLDER]),
    ("GET", "/api/games/night/:id/log", &[Header("x-kesher-log")]),
    ("GET", "/api/jobs", &[]),
    ("GET", "/api/updates/progress", &[Header("x-kesher-update-status")]),
    ("GET", "/api/games/inspect", &[FOLDER, Inside("", "path")]),
    ("GET", "/api/games/inspect/files", &[FOLDER]),
    ("GET", "/api/games/found", &[Found]),
    ("GET", "/api/unreal/projects", &[Found]),
    ("GET", "/api/unity/scripts", &[FOLDER]),
    ("GET", "/api/project-assets/list", &[FOLDER]),
    ("GET", "/api/project-assets/prefab", &[FOLDER, Inside("", "path")]),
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
    ("POST", "/api/bank/records", &[Body("dir")]),
    ("POST", "/api/images/info", &[Body("dir")]),
    ("POST", "/api/bank", &[Body("folders.*")]),
    ("POST", "/api/bank/hash", &[Body("file")]),
    ("POST", "/api/design-proposals", &[Body("dir")]),
    ("POST", "/api/checkpoints", &[Body("dir")]),
    ("POST", "/api/ideas", &[Body("dir")]),
    ("POST", "/api/skills", &[Body("roots.*")]),
    // The scoring of the model suggestion: names, sizes and numbers the app sends; nothing is opened.
    ("POST", "/api/models/suggest", &[]),
    // The "one list" report and drafts: the work list and the tasks the app sends; nothing is opened.
    // The task engine (TR8): ids, words and numbers; only the settings copy names folders, the project's and the work
    // folders' root. `paths` of a task are relative names the engine checks, never opened by the route.
    ("POST", "/v1/task-engine", &[]),
    ("GET", "/api/task-engine", &[]),
    ("GET", "/api/task-engine/tasks/:id", &[]),
    ("POST", "/api/task-engine/tasks", &[]),
    ("GET", "/api/task-engine/tasks/:id/review", &[]),
    ("POST", "/api/task-engine/tasks/:id/review/:decision", &[]),
    ("GET", "/api/task-engine/failures", &[]),
    ("POST", "/api/task-engine/sync", &[]),
    ("POST", "/api/task-engine/tasks/:id/release", &[]),
    ("POST", "/api/task-engine/tasks/:id/run", &[]),
    ("POST", "/api/task-engine/tasks/:id/stop", &[]),
    ("POST", "/api/task-engine/tasks/:id/queue", &[]),
    ("POST", "/api/task-engine/tasks/:id/unqueue", &[]),
    ("POST", "/api/task-engine/tasks/:id/ask", &[]),
    ("POST", "/api/task-engine/run-answer", &[]),
    ("PUT", "/api/task-engine/tasks/:id/model", &[]),
    ("PUT", "/api/task-engine/tasks/:id/category", &[]),
    ("PUT", "/api/task-engine/tasks/:id/paths", &[]),
    ("PUT", "/api/task-engine/tasks/:id/only-this", &[]),
    ("POST", "/api/task-engine/claude/check", &[]),
    ("POST", "/api/task-engine/codex/check", &[]),
    ("POST", "/api/task-engine/tasks/:id/built", &[]),
    ("POST", "/api/task-engine/tasks/:id/skip", &[]),
    ("POST", "/api/task-engine/tasks/:id/reassign", &[]),
    ("POST", "/api/task-engine/tasks/:id/answer", &[]),
    ("GET", "/api/task-engine/step-rules", &[]),
    ("DELETE", "/api/task-engine/step-rules", &[]),
    ("POST", "/api/task-engine/worktree-cleanup", &[]),
    ("PUT", "/api/task-engine/settings", &[Body("settings.repo"), Body("worktreesRoot")]),
    ("POST", "/api/task-engine/call/:name", &[]),
    ("POST", "/api/task-inbox/one-list/report", &[]),
    ("POST", "/api/task-inbox/one-list/drafts", &[]),
    ("POST", "/api/pc-health/sizes", &[Body("dirs.*.path")]),
    ("POST", "/api/storage/clean/sizes", &[Body("dirs.*.path")]),
    // Only compared with what a kept scan saved.
    ("POST", "/api/pc-health/disk/growth", &[]),
    ("GET", "/api/pc-health/disk/log", &[]),
    ("GET", "/api/pc-health/disk/rules", &[]),
    // Only a key of the saved facts.
    ("GET", "/api/project-facts", &[]),
    // An upload the app saved under an id in `import-tmp` of its data folder.
    ("POST", "/api/import/read", &[]),
    // Stores and lists of the app's data folder, by name or id.
    ("GET", "/api/canvases", &[]),
    ("GET", "/api/canvases/:id", &[]),
    // The chats' writes: an id, and the app's own data folder.
    ("GET", "/store/chat", &[]),
    // A token the app made up; the chats are the app's own data folder's.
    ("GET", "/store/chat-summaries/:token", &[]),
    ("POST", "/store/chat/:id", &[]),
    ("PUT", "/store/chat/:id", &[]),
    ("DELETE", "/store/chat/:id", &[]),
    ("POST", "/store/chat-patch/:id", &[]),
    ("GET", "/store/canvas/:id", &[]),
    ("POST", "/store/canvas/:id", &[]),
    ("DELETE", "/store/canvas/:id", &[]),
    ("GET", "/api/chat-reports", &[]),
    // Reports by id in the data folder, a command's log by id in its `background`, and the coach's file.
    ("GET", "/api/chat-reports/:id", &[]),
    ("POST", "/api/chat-reports/peek", &[]),
    ("GET", "/api/conversations/:id/commands/:cid/output", &[]),
    ("GET", "/api/coach/profile", &[]),
    ("GET", "/store/design-proposal/:id", &[]),
    ("POST", "/store/design-proposal/:id", &[]),
    ("GET", "/api/docs", &[]),
    ("GET", "/api/docs/:id", &[]),
    ("GET", "/api/sheets", &[]),
    ("GET", "/api/sheets/:id", &[]),
    ("GET", "/api/decks", &[]),
    ("GET", "/api/decks/:id", &[]),
    ("GET", "/api/pages", &[]),
    ("GET", "/api/pages/:id", &[]),
    ("GET", "/api/history", &[]),
    ("GET", "/api/history/changes", &[]),
    ("GET", "/api/history/:kind/:id", &[]),
    ("GET", "/store/doc/:id", &[]),
    ("POST", "/store/doc/:id", &[]),
    ("DELETE", "/store/doc/:id", &[]),
    ("GET", "/store/sheet/:id", &[]),
    ("POST", "/store/sheet/:id", &[]),
    ("DELETE", "/store/sheet/:id", &[]),
    ("GET", "/store/deck/:id", &[]),
    ("POST", "/store/deck/:id", &[]),
    ("DELETE", "/store/deck/:id", &[]),
    ("GET", "/store/page/:id", &[]),
    ("POST", "/store/page/:id", &[]),
    ("DELETE", "/store/page/:id", &[]),
    ("GET", "/store/idea/:id", &[]),
    ("POST", "/store/idea/:id", &[]),
    ("DELETE", "/store/idea/:id", &[]),
    ("GET", "/store/course/:id", &[]),
    ("POST", "/store/course/:id", &[]),
    ("DELETE", "/store/course/:id", &[]),
    // The knowledge bases of the data folder, by id.
    ("POST", "/store/knowledge-search", &[]),
    // The usage log of the data folder; the body only filters it.
    ("POST", "/api/usage-log", &[]),
    ("POST", "/api/journal/search", &[]),
    ("POST", "/api/journal/search/days", &[]),
    ("GET", "/api/journal/meetings/:day", &[]),
    ("GET", "/api/journal/actions", &[]),
    ("GET", "/api/mini-apps", &[]),
    ("GET", "/api/mini-apps/:id/versions", &[]),
    // Speech, voice and translate (`port/speech.rs`): text and audio in the body; no path is named.
    ("POST", "/api/speech/tts", &[]),
    ("PUT", "/api/speech/tts/hebrew", &[]),
    ("POST", "/api/speech/transcribe", &[]),
    ("POST", "/api/voice/:id/turn", &[]),
    ("POST", "/api/voice/:id/summary", &[]),
    ("POST", "/api/translate", &[]),
    ("GET", "/api/phone/logs", &[]),
    ("GET", "/api/phone/logs/:name", &[]),
    // Conversion (`port/engine_conversion.rs`): the project is the folder a converted plugin is removed from; `dotnet` is
    // asked for its SDKs and nothing is named.
    ("POST", "/api/engine-plugins/converted/revert", &[FOLDER]),
    ("GET", "/api/lsp/dotnet", &[]),
    // Public addresses of fixed hosts.
    ("GET", "/api/comfy/live", &[]),
    ("GET", "/api/comfy/jobs", &[]),
    ("GET", "/api/civitai/loras", &[]),
    ("GET", "/api/civitai/image", &[]),
    ("GET", "/api/stremio/poster/:id", &[]),
    ("GET", "/api/web/image", &[]),
    ("GET", "/api/web-read", &[]),
    // A saved chat of the data folder, by id; the route asks `readable` for its file.
    ("GET", "/api/watch/chats/:id", &[]),
    ("GET", "/api/runs/:id/transcript", &[]),
    ("GET", "/api/runs/:id/steps", &[]),
    ("GET", "/api/conversations/:id/peek", &[]),
    ("GET", "/api/conversations/:id/handoff", &[]),
    ("GET", "/api/conversations/:id/export", &[]),
    // Days by name (`YYYY-MM-DD`) in the data folder's journal.
    ("POST", "/api/journal/captures", &[]),
    ("GET", "/api/pipelines", &[]),
    ("GET", "/api/pipelines/:id", &[]),
    ("DELETE", "/api/pipelines/:id", &[]),
    ("GET", "/api/plugins/:id/storage/:key", &[]),
    // What runs on this computer: nothing is named, and only names and project folders are answered.
    ("GET", "/api/pc/programs", &[]),
    ("GET", "/api/pc/fullscreen", &[]),
    ("GET", "/api/pc/unity-editors", &[]),
    ("GET", "/api/pc/llama-servers", &[]),
    ("GET", "/api/pc/smi", &[]),
    ("GET", "/api/pc/drives", &[]),
    ("GET", "/api/pc/agent-clis", &[]),
    ("POST", "/api/lsp/csharp/install", &[]),
    ("GET", "/api/pc/power", &[]),
    ("GET", "/api/pc/gpu-list", &[]),
    ("GET", "/api/pc/gpu-counters", &[]),
    ("GET", "/api/shares", &[]),
    // Run records: the ids are plain names, checked by the route.
    ("GET", "/store/run-record", &[]),
    ("POST", "/store/run-record/:chat/:run", &[]),
    ("DELETE", "/store/run-record/:chat/:run", &[]),
    // A run's undo: every file it may write is named, so it must be under the roots and no secret.
    ("POST", "/store/run-undo/:chat/:run", &[Body("paths.*")]),
    ("POST", "/store/locks", &[]),
    ("POST", "/store/rooms", &[]),
    ("POST", "/store/invites", &[]),
    ("POST", "/store/shares", &[]),
    ("POST", "/store/typing", &[]),
    // A guest's scene reads (`port/guest_scenes.rs`): the engine project's folder and the file inside it.
    ("GET", "/store/guest/godot/scene", &[PROJECT, Inside("project", "scene")]),
    ("GET", "/store/guest/godot/asset", &[PROJECT, Inside("project", "path")]),
    ("GET", "/store/guest/unity/scene", &[PROJECT, Inside("project", "scene")]),
    ("GET", "/store/guest/unity/asset", &[PROJECT, Inside("project", "path")]),
    ("GET", "/api/conversations/:id/share", &[]),
    ("GET", "/store/file/:name", &[]),
    ("POST", "/store/file/:name", &[]),
    ("GET", "/store/prompts", &[]),
    ("POST", "/store/prompts", &[]),
    ("DELETE", "/store/prompts/:id", &[]),
    ("GET", "/api/study/prefs", &[]),
    ("GET", "/api/study/grades", &[]),
    ("GET", "/api/study/timetable", &[]),
    ("GET", "/api/study/goal", &[]),
    ("GET", "/api/study/recordings", &[]),
    ("GET", "/api/study/avatar", &[]),
    ("GET", "/store/task-inbox/tasks", &[]),
    ("GET", "/store/task-inbox/tasks/:id", &[]),
    ("GET", "/store/task-inbox/log-lines", &[]),
    // One field of a queued task, by its id, in the app's own queue file.
    ("POST", "/store/task-inbox/tasks/:id/category", &[]),
    ("POST", "/store/task-inbox/tasks/:id/only-this", &[]),
    ("GET", "/api/training/datasets", &[]),
    ("POST", "/api/usage", &[]),
    // Settings: read from the data folder, or a patch the app applies itself.
    ("GET", "/api/chat-bar", &[]),
    ("PUT", "/api/chat-bar", &[]),
    ("GET", "/api/web-filter", &[]),
    ("PUT", "/api/web-filter", &[]),
    ("GET", "/api/settings/keyboard", &[]),
    ("GET", "/api/permissions", &[]),
    ("GET", "/api/permissions/auto-review", &[]),
    ("PUT", "/api/permissions/auto-review", &[]),
    ("PUT", "/api/permissions/:index", &[]),
    ("DELETE", "/api/permissions/:index", &[]),
    ("GET", "/api/chat/debate", &[]),
    ("PUT", "/api/chat/debate", &[]),
    ("GET", "/api/chat/effort", &[]),
    ("PUT", "/api/chat/effort", &[]),
    ("GET", "/api/model-team", &[]),
    ("PUT", "/api/model-team", &[]),
    ("GET", "/api/settings", &[]),
    ("PUT", "/api/settings", &[]),
    // Its body's `repo` is never answered: a body that names it is left to the app (`port/task_inbox_run.rs`).
    ("PUT", "/api/task-inbox/settings", &[]),
    ("GET", "/api/pins", &[]),
    ("PUT", "/api/pins", &[]),
    ("GET", "/api/shortcuts", &[]),
    ("GET", "/api/text-helper/actions", &[]),
    ("GET", "/api/self-work/folder", &[]),
    ("GET", "/api/self-work/board", &[]),
    ("GET", "/api/plugins/dev", &[]),
    ("PUT", "/api/light-jobs", &[]),
    ("PUT", "/api/model-router", &[]),
    ("PUT", "/api/cpu-pool", &[]),
    ("PUT", "/api/light-profile", &[]),
    ("PUT", "/api/storage/data-drive", &[]),
    ("PUT", "/api/remote/anywhere-mode", &[]),
    ("PUT", "/api/remote/allow-funnel", &[]),
    ("PUT", "/api/checkpoints", &[]),
    ("PUT", "/api/engines/load-rules", &[]),
    ("PUT", "/api/engines/auto-setup", &[]),
    ("PUT", "/api/claude-plugins/sandbox", &[]),
    ("PUT", "/api/claude-plugins/auto-update", &[]),
    ("PUT", "/api/plugins/:id", &[]),
    ("GET", "/api/downloads/busy", &[]),
    ("GET", "/api/downloads/concurrency", &[]),
    ("GET", "/api/downloads/limit", &[]),
    ("GET", "/api/downloads/parts", &[]),
    ("GET", "/api/downloads/verify-auto", &[]),
    ("GET", "/api/downloads/notify", &[]),
    ("GET", "/api/ideas/audio-settings", &[]),
    ("GET", "/api/privacy", &[]),
    ("GET", "/api/control/settings", &[]),
    ("GET", "/api/own-network", &[]),
    ("GET", "/api/user", &[]),
    ("GET", "/api/figma", &[]),
    ("GET", "/api/models/folders", &[]),
    ("GET", "/api/travel/places", &[]),
    ("GET", "/api/claude/usage", &[]),
    ("PUT", "/api/models/folders", &[Body("modelsDir"), Body("folders.*.folder")]),
    ("PUT", "/api/downloads/busy", &[]),
    ("PUT", "/api/downloads/concurrency", &[]),
    ("PUT", "/api/downloads/limit", &[]),
    ("PUT", "/api/downloads/parts", &[]),
    ("PUT", "/api/downloads/verify-auto", &[]),
    ("PUT", "/api/downloads/notify", &[]),
    ("PUT", "/api/agent-overlay/settings", &[]),
    ("PUT", "/api/api-keys/settings", &[]),
    ("PUT", "/api/coach/settings", &[]),
    ("PUT", "/api/guests/settings", &[]),
    ("PUT", "/api/remote/devices", &[]),
    ("PUT", "/api/ideas/audio-settings", &[]),
    ("PUT", "/api/media/encoders", &[]),
    ("PUT", "/api/vision/choice", &[]),
    ("PUT", "/api/mcp-server", &[]),
    ("PUT", "/api/user", &[]),
    ("PUT", "/api/onboarding", &[]),
    ("PUT", "/api/parts/simple", &[]),
    ("PUT", "/api/web-engine", &[]),
];

/// The run kinds of `POST /v1/runs` and where their paths are. A drive walk's other drives and KesherAI folders are
/// only left out or labelled, never walked. The voice runs take names and data only, and kesherd derives their folders.
/// A kind that is not listed is declined: `voice-install` is one, since it writes under the app's `engines`, so the app
/// sets the voice engine up itself.
const RUNS: &[(&str, &[&str])] = &[
    ("model-scan", &["folders.*.folder"]),
    ("disk-index", &["root"]),
    ("big-folders", &["roots.*.path"]),
    ("dupes", &["folders.*"]),
    ("storage-walk", &["folders.*.path"]),
    ("drive-walk", &["drives.*.root"]),
    // Writes into the models folders, see `may_download`.
    ("download", &[]),
    ("calibrate-bench", &["model"]),
    ("media-prep", &["source"]),
    // The export reads its inputs and writes one new file into `folder`; the test and the benchmark take no path.
    ("media-export", &["inputs.*", "folder"]),
    ("encoder-test", &[]),
    ("encoder-bench", &[]),
    // `model_files` holds them to the app's models folder and the folders `config.json` lists.
    ("models-delete", &["path"]),
    ("models-move", &["from"]),
    // Names places by id; kesherd derives the folders, and the ones a request repeats are only compared (`clean_spots`).
    ("clean-spots", &[]),
    ("godot-script", &["project"]),
    ("unreal-headless", &["project"]),
    // Also writes a night build, see `may_build`.
    ("game-build", &["project"]),
    ("whisper", &[]),
    ("voice-say", &[]),
    ("system-voice", &[]),
    // Names a dataset and a result, never a path (`train_runs`).
    ("chat-train", &[]),
    // Names a work folder of the parts engine, never a path (`part_seg`).
    ("part-seg", &[]),
];

/// Folder names that hold keys, passwords or a browser's profile.
const SECRET_FOLDERS: &[&str] = &[
    ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".password-store", "gcloud", "keychains", ".mozilla", ".thunderbird",
    "google-chrome", "chromium", "microsoft-edge", "bravesoftware", "vivaldi", "opera software", "user data",
];
/// The same, told by two folders.
const SECRET_PAIRS: &[(&str, &str)] = &[
    (".config", "gh"),
    ("google", "chrome"),
    ("google", "chrome beta"),
    ("google", "chrome sxs"),
    ("microsoft", "edge"),
    ("microsoft", "credentials"),
    ("microsoft", "protect"),
    ("microsoft", "vault"),
    ("mozilla", "firefox"),
    ("application support", "firefox"),
];
const SECRET_FILES: &[&str] = &[
    ".netrc", "_netrc", ".npmrc", ".pypirc", ".git-credentials", ".env", ".dockercfg", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519",
    "credentials", "credentials.json", ".credentials.json", ".claude.json", "mcp-auth.json", "mcp.json", ".mcp.json", "google-client.json",
    "watch-tokens.json", "free-cloud.json", "hub-secret.txt", "server-key.sealed", "server-key.sealed.old", "secrets.json", "secrets.yaml",
    "secrets.yml", "secrets.toml", "login data", "cookies", "cookies.sqlite", "cookies.txt", "logins.json", "key4.db", "local state", "web data",
];
const SECRET_ENDINGS: &[&str] = &[".pem", ".key", ".pfx", ".p12", ".ppk", ".kdbx", ".keystore", ".jks", ".env"];

/// Whether a path names keys, passwords, tokens or a browser's profile: refused even inside an allowed folder. By names
/// only, so give it a resolved path where a link could matter.
pub fn secret(path: &Path) -> bool {
    let names: Vec<String> = path
        .components()
        .filter_map(|c| match c {
            Component::Normal(name) => Some(name.to_string_lossy().to_lowercase()),
            _ => None,
        })
        .collect();
    let Some(file) = names.last() else { return false };
    names.iter().any(|n| SECRET_FOLDERS.contains(&n.as_str()))
        || names.windows(2).any(|w| SECRET_PAIRS.iter().any(|(a, b)| w[0] == *a && w[1] == *b))
        || SECRET_FILES.contains(&file.as_str())
        || SECRET_ENDINGS.iter().any(|e| file.ends_with(e))
        || file.starts_with(".env.")
        // A repository's settings may hold a token in an address.
        || (file == "config" && names.len() > 1 && names[names.len() - 2] == ".git")
}

/// A full path with no `..`; on Windows on a drive letter (no share or device, which even a look at would contact) and
/// with no name Windows reads as another one.
fn plain(path: &Path) -> bool {
    if !path.is_absolute() || path.as_os_str().as_encoded_bytes().contains(&0) {
        return false;
    }
    path.components().all(|part| match part {
        Component::ParentDir => false,
        #[cfg(windows)]
        Component::Prefix(p) => matches!(p.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)),
        #[cfg(windows)]
        Component::Normal(name) => name.to_str().is_some_and(|n| !n.contains(':') && !n.ends_with(['.', ' '])),
        _ => true,
    })
}

/// The path with links, junctions and short names resolved. What does not exist yet is added to its resolved parent;
/// `None` for a path that is not [`plain`], a link to nothing, or a folder that cannot be looked at.
fn resolve(path: &Path) -> Option<PathBuf> {
    if !plain(path) {
        return None;
    }
    let mut base = path;
    let mut missing: Vec<OsString> = Vec::new();
    loop {
        match fs::canonicalize(base) {
            Ok(mut real) => {
                real.extend(missing.iter().rev());
                return Some(real);
            }
            Err(e) if e.kind() == ErrorKind::NotFound && fs::symlink_metadata(base).is_err() => {
                missing.push(base.file_name()?.to_os_string());
                base = base.parent()?;
            }
            Err(_) => return None,
        }
    }
}

fn home() -> Option<PathBuf> {
    let name = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(name).map(PathBuf::from).and_then(|p| resolve(&p))
}

/// The checks of one request.
struct Guard {
    app: Option<PathBuf>,
    roots: Vec<PathBuf>,
    sessions: Vec<PathBuf>,
}

impl Guard {
    /// Reads the roots file now, so a project the user just added counts at once.
    fn load(app: Option<&Path>) -> Guard {
        let app = app.and_then(resolve);
        let (mut roots, mut sessions) = (Vec::new(), Vec::new());
        if let (Some(app), Some(home)) = (&app, home()) {
            let mut text = String::new();
            let read = fs::File::open(app.join(ROOTS_FILE)).and_then(|f| f.take(MAX_ROOTS_FILE + 1).read_to_string(&mut text));
            let file = read.ok().filter(|&n| n as u64 <= MAX_ROOTS_FILE).and_then(|_| Json::parse(&text));
            // Never a drive's or the system's root, the home folder or one above it, or one that holds the app's data.
            let valid = |p: &PathBuf| p.parent().is_some() && !home.starts_with(p) && !app.starts_with(p) && !secret(p) && p.exists();
            let list = |key: &str| match file.as_ref().and_then(|f| f.get(key)) {
                Some(Json::Arr(items)) => items.iter().take(MAX_ROOTS).filter_map(|v| resolve(Path::new(v.as_str()?))).filter(&valid).collect(),
                _ => Vec::new(),
            };
            roots = list("roots");
            sessions = list("sessions");
        }
        Guard { app, roots, sessions }
    }

    /// Whether a resolved path is the app's own: a file directly in its data folder (settings, keys, this module's roots
    /// file) or kesherd's own folder there.
    fn own(&self, real: &Path) -> bool {
        self.app.as_ref().is_some_and(|app| (real.parent() == Some(app) && !real.is_dir()) || real.starts_with(app.join("kesherd")))
    }

    /// Whether a resolved path is under an allowed folder and holds no secret.
    fn inside(&self, real: &Path) -> bool {
        !secret(real) && !self.own(real) && self.roots.iter().any(|root| real.starts_with(root))
    }

    fn allows(&self, path: &Path) -> bool {
        resolve(path).is_some_and(|real| self.inside(&real))
    }

    fn text_allowed(&self, value: Option<&str>) -> bool {
        value.is_some_and(|v| self.allows(Path::new(v)))
    }

    /// A repository: the folder, and the top folder git would read from it.
    fn repo(&self, path: &str) -> bool {
        let Some(real) = resolve(Path::new(path)).filter(|r| self.inside(r)) else { return false };
        real.ancestors().find(|a| a.join(".git").exists()).is_none_or(|top| self.inside(top))
    }

    fn body(&self, body: &Json, at: &str) -> bool {
        let (key, rest) = at.split_once('.').map_or((at, None), |(k, r)| (k, Some(r)));
        let each = |value: &Json| match rest {
            Some(rest) => self.body(value, rest),
            None => self.text_allowed(value.as_str()),
        };
        if key == "*" {
            return matches!(body, Json::Arr(items) if items.iter().all(each));
        }
        // An absent member is the route's to refuse.
        body.get(key).is_none_or(each)
    }

    /// `x-kesher-projects`: the lists kesherd reads are the ones under the real home folders, and every project the app
    /// names is allowed.
    fn found(&self, head: &Request) -> bool {
        let Some(sent) = header(head, "x-kesher-projects").and_then(|t| Json::parse(&t)) else { return false };
        let same = |value: &Json, real: Option<PathBuf>| value.as_str().and_then(|v| resolve(Path::new(v))).is_some_and(|v| Some(v) == real);
        let app_data = std::env::var_os("APPDATA").map(PathBuf::from).and_then(|p| resolve(&p));
        !self.roots.is_empty()
            && sent.get("home").is_some_and(|v| same(v, home()))
            && sent.get("appData").is_none_or(|v| same(v, app_data))
            && sent.get("unrealFile").is_none_or(|v| self.text_allowed(v.as_str()))
            && self.body(&sent, "unity.*")
            && self.body(&sent, "godot.*")
    }

    /// A download, the one run that writes a file a request names. Never the roots file (by its name or a short one
    /// Windows gives it), the app's `config.json` (it names the models folder), anything under the app's `engines`
    /// (programs and scripts run from there) or in kesherd's own folder. The rest is `download`'s own check.
    fn may_download(&self, body: &Json) -> bool {
        let text = |key: &str| body.get(key).and_then(Json::as_str).unwrap_or_default();
        let (root, path) = (text("root"), text("path"));
        if root == "engines" || path.contains('~') || path.to_ascii_lowercase().contains(ROOTS_FILE) {
            return false;
        }
        let Some(app) = &self.app else { return false };
        // The folder `root` names, as `download` finds it.
        let config = fs::read_to_string(app.join("config.json")).ok().and_then(|t| Json::parse(&t));
        let set = |keys: &[&str]| {
            let value = keys.iter().try_fold(config.as_ref()?, |v, k| v.get(k))?;
            value.as_str().filter(|s| !s.is_empty()).map(PathBuf::from).filter(|p| p.is_absolute())
        };
        let folder = match root {
            "models" => Some(set(&["modelsDir"]).unwrap_or_else(|| app.join("models"))),
            "comfy-models" => set(&["comfyui", "modelsDir"]),
            "heavy-models" => set(&["heavyDir"]).map(|d| d.join("models")),
            _ => None,
        };
        // Not one of the folders: `download` refuses it itself.
        let Some(folder) = folder else { return true };
        // In small letters, as Windows and macOS compare names. `engines` may be a link to another drive.
        let small = |p: &Path| PathBuf::from(p.to_string_lossy().to_lowercase());
        let Some(file) = resolve(&folder.join(path)).map(|p| small(&p)) else { return false };
        let kept = |folder: PathBuf| !file.starts_with(small(&folder)) && resolve(&folder).is_some_and(|real| !file.starts_with(small(&real)));
        file != small(&app.join("config.json")) && kept(app.join("engines")) && kept(app.join("kesherd"))
    }

    /// A game build writes into its project's own `Builds/Web` (the project is checked as the others), and a night
    /// build into `night-builds` of the app's data folder or of the heavy folder `config.json` names; nowhere else.
    fn may_build(&self, body: &Json) -> bool {
        let text = |key: &str| body.get(key).and_then(Json::as_str).unwrap_or_default();
        let (project, out) = (PathBuf::from(text("project")), PathBuf::from(text("out")));
        if body.get("out").is_none() || out == project.join("Builds").join("Web") {
            return true;
        }
        let Some(app) = &self.app else { return false };
        let config = fs::read_to_string(app.join("config.json")).ok().and_then(|t| Json::parse(&t));
        let heavy = config.as_ref().and_then(|c| c.get("heavyDir")?.as_str()).map(PathBuf::from).filter(|p| p.is_absolute());
        let Some(real) = resolve(&out).filter(|real| !secret(real)) else { return false };
        [Some(app.clone()), heavy].into_iter().flatten().any(|folder| resolve(&folder.join("night-builds")).is_some_and(|night| real.starts_with(night)))
    }

    fn check(&self, src: Src, head: &Request, body: &[u8]) -> bool {
        let all = |name: &str| head.query_values(name);
        let json = || std::str::from_utf8(body).ok().and_then(Json::parse);
        match src {
            Query(name) => all(name).is_some_and(|v| v.iter().all(|v| v.is_empty() || self.text_allowed(Some(v)))),
            Lines(name) => all(name).is_some_and(|v| v.iter().flat_map(|v| v.split('\n')).all(|line| line.is_empty() || self.text_allowed(Some(line)))),
            Repo(name) => all(name).is_some_and(|v| v.iter().all(|v| self.repo(v))),
            Sessions(name) => all(name).is_some_and(|v| {
                v.iter().all(|v| resolve(&Path::new(v).join("projects")).is_some_and(|real| !secret(&real) && self.sessions.iter().any(|s| real.starts_with(s))))
            }),
            Header(name) => head.header(name).is_none() || self.text_allowed(header(head, name).as_deref()),
            Inside(project, name) => {
                let project = if project.is_empty() { header(head, "x-kesher-folder") } else { head.query_value(project) };
                let Some(rel) = head.query_value(name) else { return true };
                let Some(dir) = project.and_then(|p| resolve(Path::new(&p))) else { return false };
                let rel = rel.replace('\\', "/");
                rel.split('/').all(|part| !matches!(part, "" | "." | "..") && !part.contains(':')) && resolve(&dir.join(rel)).is_some_and(|real| real.starts_with(&dir) && self.inside(&real))
            }
            Body(at) => json().is_none_or(|b| self.body(&b, at)),
            Found => self.found(head),
            Run => {
                let Some(body) = json() else { return true };
                let kind = body.get("kind").and_then(Json::as_str);
                let Some((name, folders)) = RUNS.iter().find(|(name, _)| kind == Some(name)) else { return false };
                if *name == "download" {
                    self.may_download(&body)
                } else {
                    (*name != "game-build" || self.may_build(&body)) && folders.iter().all(|at| self.body(&body, at))
                }
            }
        }
    }
}

/// Whether the download queue may write `path` under the folder `root` names: the rule of the `download` run.
pub(crate) fn may_queue(app: &Path, root: &str, path: &str) -> bool {
    let body = Json::Obj(vec![("root".into(), Json::text(root)), ("path".into(), Json::text(path))]);
    Guard::load(Some(app)).may_download(&body)
}

/// Whether a request may name `path`, for the code that opens it: under an allowed folder of the app, links followed,
/// and no secret. `app` is the app's data folder.
pub(crate) fn readable(app: Option<&Path>, path: &Path) -> bool {
    Guard::load(app).allows(path)
}

/// Whether `path`, which kesherd derived itself from a folder of its own and a name, is there and is inside `folder`,
/// links followed.
pub fn derived(folder: &Path, path: &Path) -> bool {
    path.exists() && resolve(folder).zip(resolve(path)).is_some_and(|(folder, real)| real.starts_with(folder) && !secret(&real))
}

/// A header's value, percent-decoded.
fn header(head: &Request, name: &str) -> Option<String> {
    head.header(name).and_then(|v| protocol::form_decode(&v.replace('+', "%2B")))
}

/// Whether `pattern` (`:name` matches any one segment) fits `path`.
fn fits(pattern: &str, path: &str) -> bool {
    let mut got = path.split('/');
    pattern.split('/').all(|want| got.next().is_some_and(|g| want == g || (want.starts_with(':') && !g.is_empty()))) && got.next().is_none()
}

/// The rule of a request: of the patterns that fit, the one with the fewest `:name` segments, as the router picks.
fn rule(method: &str, path: &str) -> Option<&'static [Src]> {
    let fitting = RULES.iter().filter(|(m, pattern, _)| *m == method && fits(pattern, path));
    fitting.min_by_key(|(_, pattern, _)| pattern.matches(':').count()).map(|(_, _, src)| *src)
}

/// Whether a request that passed the token may run: `app` is the app's data folder from kesherd's own start.
pub(crate) fn permits(head: &Request, body: &[u8], app: Option<&Path>) -> bool {
    // The web files' folder comes from the command line, and they check their own paths.
    if head.path.starts_with(crate::web_files::PREFIX) {
        return true;
    }
    let Some(sources) = rule(&head.method, &head.path) else { return false };
    let data = head.header(crate::api::DATA_HEADER);
    if data.is_none() && sources.is_empty() {
        return true;
    }
    let guard = Guard::load(app);
    // The data folder a request names is the app's own or nothing.
    if data.is_some() {
        let named = header(head, crate::api::DATA_HEADER).and_then(|d| resolve(Path::new(&d)));
        if named.is_none() || named != guard.app {
            return false;
        }
    }
    sources.iter().all(|src| guard.check(*src, head, body))
}

#[cfg(test)]
#[path = "guard_tests.rs"]
mod tests;
