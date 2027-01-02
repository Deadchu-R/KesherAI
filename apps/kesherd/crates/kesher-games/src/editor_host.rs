//! The editors connected to this kesherd, one Godot and one Unreal, as the core's [`EditorHost`]. The core decides who
//! may reach them (`port/games_owner.rs`). The Unreal link only holds the connection: nothing asks it yet.

use std::net::TcpStream;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use kesher_core::games_api::{EditorAnswer, EditorHost};
use kesher_core::json::Value;
use kesher_core::protocol::Request;

use super::editor_link::EditorLink;
use super::editor_routes::{self, Answer, GodotHost};
use super::editor_upgrade::{take, Socket};
use super::godot::Editor;
use super::godot_link::GodotLink;
use super::{editor_start, engine_find, KesherGames};

struct Links {
    godot_socket: Arc<EditorLink>,
    godot: Mutex<GodotLink>,
    unreal_socket: Arc<EditorLink>,
}

fn links() -> &'static Links {
    static LINKS: OnceLock<Links> = OnceLock::new();
    LINKS.get_or_init(|| {
        let next = AtomicU64::new(1);
        let id = move || format!("k{}", next.fetch_add(1, Ordering::Relaxed));
        let now = || kesher_base::date::iso(SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64));
        let godot = GodotLink::new(Box::new(id), Box::new(now));
        Links { godot_socket: godot.link(), godot: Mutex::new(godot), unreal_socket: EditorLink::new("Unreal Editor", &["hello", "play", "changed"]) }
    })
}

impl EditorHost for KesherGames {
    fn editor_socket(&self, head: &Request, stream: TcpStream, received: &[u8], token: &str) {
        let (socket, link) = if head.path == Socket::Unreal.path() { (Socket::Unreal, &links().unreal_socket) } else { (Socket::Godot, &links().godot_socket) };
        // A refusal is already written to the caller.
        let _ = take(socket, head, stream, received, link, "", token);
    }

    fn close_editors(&self) {
        links().godot_socket.close();
        links().unreal_socket.close();
    }

    fn editor_route(&self, method: &str, path: &str, body: &Value, app: &Path) -> Option<EditorAnswer> {
        // Only the status lists the editors installed here, which means a look at the disk.
        let editors: Vec<Editor> = if path == "/api/godot" {
            engine_find::godot(app).iter().map(|e| Editor { path: e.path.clone(), csharp: e.csharp, version: e.version.clone() }).collect()
        } else {
            Vec::new()
        };
        let mut link = links().godot.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(asked) = editor_routes::ask(method, path, body, &mut link) {
            // The wait for the editor is outside the lock.
            drop(link);
            return Some(editor_answer(asked()));
        }
        let mut spawn = |program: &Path, args: &[String], dir: &Path| {
            let _ = editor_start::start(program, args, dir);
        };
        let mut host = GodotHost { link: &mut link, editors: &editors, spawn: &mut spawn, local: false };
        editor_routes::godot(method, path, body, &mut host).map(editor_answer)
    }
}

fn editor_answer(answer: Answer) -> EditorAnswer {
    match answer {
        Answer::Json(status, value) => EditorAnswer::Json(status, value),
        Answer::Png(bytes) => EditorAnswer::Png(bytes),
    }
}
