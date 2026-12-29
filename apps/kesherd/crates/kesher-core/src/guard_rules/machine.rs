//! Computer control.

use crate::guard::{Group, Src::Body};

pub(super) static GROUP: Group = Group {
    owns: &[
        "/v1/pty",
        "/v1/lsp",
        "/api/lsp",
        "/api/pc",
        "/api/control",
    ],
    rules: &[
        ("GET", "/v1/pty", &[]),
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
    ],
    runs: &[],
};
