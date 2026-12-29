//! Devices, access and notifications.

use crate::guard::{Group, PROJECT, Src::Inside};

pub(super) static GROUP: Group = Group {
    owns: &[
        "/api/guests",
        "/api/remote",
        "/api/own-network",
        "/api/shares",
        "/api/conversations/:id/share",
        "/api/watch",
        "/store/locks",
        "/store/rooms",
        "/store/invites",
        "/store/shares",
        "/store/typing",
        "/store/guest",
    ],
    rules: &[
        ("GET", "/api/watch/chats/:id", &[]),
        ("GET", "/api/shares", &[]),
        ("POST", "/store/locks", &[]),
        ("POST", "/store/rooms", &[]),
        ("POST", "/store/invites", &[]),
        ("POST", "/store/shares", &[]),
        ("POST", "/store/typing", &[]),
        ("GET", "/store/guest/godot/scene", &[PROJECT, Inside("project", "scene")]),
        ("GET", "/store/guest/godot/asset", &[PROJECT, Inside("project", "path")]),
        ("GET", "/store/guest/unity/scene", &[PROJECT, Inside("project", "scene")]),
        ("GET", "/store/guest/unity/asset", &[PROJECT, Inside("project", "path")]),
        ("GET", "/api/conversations/:id/share", &[]),
        ("PUT", "/api/remote/anywhere-mode", &[]),
        ("PUT", "/api/remote/allow-funnel", &[]),
        ("GET", "/api/own-network", &[]),
        ("PUT", "/api/guests/settings", &[]),
        ("PUT", "/api/remote/devices", &[]),
    ],
    runs: &[],
};
