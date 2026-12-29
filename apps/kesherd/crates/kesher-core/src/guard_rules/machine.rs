//! Computer control.

use crate::guard::{Group, Src::Body};

pub(super) static GROUP: Group = Group {
    owns: &[
        "/v1/pty",
        "/v1/computer",
        "/v1/lsp",
        "/api/lsp",
        "/api/pc",
        "/api/control",
        "/api/agent-clis",
        "/api/ssh",
        "/api/ides",
    ],
    rules: &[
        ("GET", "/v1/pty", &[]),
        // The app takes the computer's host calls and posts answers (`control/app_host.rs`): nothing names a path.
        ("POST", "/v1/computer", &[]),
        // The C# language server (`lsp.rs`): only its start names a path, and it is the folder the server runs in.
        ("POST", "/v1/lsp/open", &[Body("project")]),
        ("POST", "/v1/lsp/send", &[]),
        ("GET", "/v1/lsp/messages", &[]),
        ("POST", "/v1/lsp/close", &[]),
        // `dotnet` is asked for its SDKs and nothing is named.
        ("GET", "/api/lsp/dotnet", &[]),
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
        ("GET", "/api/control/settings", &[]),
        // The terminal page's SSH and editor routes (`port/terminal_page.rs`), which also answer only while the settings
        // give this group to kesherd. Nothing named here is a path of this computer: `folder` of `/api/ssh/path` is on
        // the other computer, an editor's `id` is matched against the editors found.
        ("GET", "/api/agent-clis", &[]),
        ("GET", "/api/ssh", &[]),
        ("POST", "/api/ssh/key", &[]),
        ("POST", "/api/ssh/check", &[]),
        ("POST", "/api/ssh/install", &[]),
        ("POST", "/api/ssh/path", &[]),
        ("GET", "/api/ides", &[]),
        ("GET", "/api/ides/look", &[]),
        // Stricter than the app, which opens any file: only one under an allowed folder, never a secret or a share.
        ("POST", "/api/ides/open", &[Body("file")]),
    ],
    runs: &[],
};
