//! Connectors, plugins and updates. Every route here reads, or answers a settings patch the app saves: kesherd writes
//! nothing, starts nothing and holds no sign-in for them. Installing, updating, running a plugin, signing in and syncing
//! have no route (docs/security/connectors-switch.md; `tests/connectors_guard.rs` holds that).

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
        // The data folder's job records only.
        ("GET", "/api/jobs", &[]),
        // The update script's status file, which the app names.
        ("GET", "/api/updates/progress", &[Header("x-kesher-update-status")]),
        // A list, not the app's "new skill" of the same path: every folder it names is checked.
        ("POST", "/api/skills", &[Body("roots.*")]),
        // The data folder's own files, by an id the route checks.
        ("GET", "/api/mini-apps", &[]),
        ("GET", "/api/mini-apps/:id/versions", &[]),
        ("GET", "/api/plugins/:id/storage/:key", &[]),
        ("GET", "/api/plugins/dev", &[]),
        // Patches from the body alone. The app checks who may ask before it asks.
        ("PUT", "/api/storage/data-drive", &[]),
        ("PUT", "/api/claude-plugins/sandbox", &[]),
        ("PUT", "/api/claude-plugins/auto-update", &[]),
        ("PUT", "/api/plugins/:id", &[]),
        ("PUT", "/api/mcp-server", &[]),
        ("PUT", "/api/parts/simple", &[]),
    ],
    runs: &[],
};
