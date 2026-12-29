//! Connectors, plugins and updates.

use crate::guard::{Group, Src::{Body, Header}};

pub(super) static GROUP: Group = Group {
    owns: &[
        "/api/mcp-server",
        "/api/plugins",
        "/api/claude-plugins",
        "/api/skills",
        "/api/mini-apps",
        "/api/parts",
        "/api/jobs",
        "/api/updates",
        "/api/storage/data-drive",
    ],
    rules: &[
        ("GET", "/api/jobs", &[]),
        ("GET", "/api/updates/progress", &[Header("x-kesher-update-status")]),
        ("POST", "/api/skills", &[Body("roots.*")]),
        ("GET", "/api/mini-apps", &[]),
        ("GET", "/api/mini-apps/:id/versions", &[]),
        ("GET", "/api/plugins/:id/storage/:key", &[]),
        ("GET", "/api/plugins/dev", &[]),
        ("PUT", "/api/storage/data-drive", &[]),
        ("PUT", "/api/claude-plugins/sandbox", &[]),
        ("PUT", "/api/claude-plugins/auto-update", &[]),
        ("PUT", "/api/plugins/:id", &[]),
        ("PUT", "/api/mcp-server", &[]),
        ("PUT", "/api/parts/simple", &[]),
    ],
    runs: &[],
};
