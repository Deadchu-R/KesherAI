//! Connectors, plugins and updates. Every route here reads, answers a settings patch the app saves, takes and gives back
//! the group's owner lock, holds the app's connector sign-ins in memory (`POST /api/connectors/sign-ins`, which renews
//! them at their service), or runs the installed plugins the app approved (`POST /api/connectors/plugins`): kesherd
//! writes no file of the group but that lock's record and a plugin's empty data folder, and starts only plugins.
//! Installing, updating, the interactive sign-in and syncing have no route (docs/security/connectors-switch.md;
//! `tests/connectors_guard.rs` holds that).

use crate::guard::{Group, Src::{Body, Header}};

pub(super) static GROUP: Group = Group {
    owns: &[
        "/api/connectors",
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
        // Who holds the group (`port/connectors_owner.rs`): the request names no path but the app's data folder, which is
        // checked on every request.
        ("GET", "/api/connectors/owner", &[]),
        ("POST", "/api/connectors/owner", &[]),
        // Connector sign-ins between the app and kesherd (`port/connectors_sign_ins.rs`): the body names no path.
        ("POST", "/api/connectors/sign-ins", &[]),
        // Plugins run by kesherd (`port/connectors_plugins.rs`): the route itself keeps a plugin's folder inside the data
        // folder's `plugins` and picks its data folder.
        ("POST", "/api/connectors/plugins", &[]),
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
