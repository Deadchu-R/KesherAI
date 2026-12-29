//! SH5.2: how large a request body each route takes, as the app's server sets it (packages/core/src/server.ts and the
//! route files). A library: nothing serves with it yet. A route not listed takes [`USUAL`].
//!
//! `tests/route_limits.rs` holds this to every route the server registers (`route-limits.jsonl`).

/// The server's own limit.
pub const USUAL: u64 = 25 * 1024 * 1024;

/// The routes with their own limit: method, pattern (`:name` is one segment), bytes.
const OWN: &[(&str, &str, u64)] = &[
    ("POST", "/api/appearance/background", 12582912),
    ("POST", "/api/bg-remove/remove", 62914560),
    ("PUT", "/api/canvases/:id", 8388608),
    ("POST", "/api/chat-reports", 314572800),
    ("POST", "/api/chat-reports/:id/add", 314572800),
    ("POST", "/api/chat-reports/import", 62914560),
    ("POST", "/api/chat-reports/peek", 314572800),
    ("POST", "/api/comfy-ui/edit", 20971520),
    ("POST", "/api/conversations/:id/files", 314572800),
    ("POST", "/api/conversations/:id/files/piece", 16777216),
    ("POST", "/api/conversations/:id/share/mute", 1024),
    ("PUT", "/api/conversations/:id/share/replies", 2048),
    ("POST", "/api/conversations/:id/typing", 256),
    ("POST", "/api/decks", 20971520),
    ("PUT", "/api/decks/:id", 20971520),
    ("POST", "/api/devices/heavy-run", 36001112),
    ("POST", "/api/docs", 4194304),
    ("PUT", "/api/docs/:id", 4194304),
    ("POST", "/api/docs/:id/write", 4194304),
    ("POST", "/api/docs/import-docx", 47185920),
    ("POST", "/api/guest/chats/:id/messages", 65536),
    ("POST", "/api/guest/chats/:id/reply", 16384),
    ("POST", "/api/guest/chats/:id/typing", 256),
    ("POST", "/api/guest/locks/release", 2048),
    ("POST", "/api/guest/locks/take", 2048),
    ("POST", "/api/guest/rooms/beat", 32768),
    ("POST", "/api/guest/rooms/leave", 4096),
    ("PUT", "/api/guests/google", 4096),
    ("POST", "/api/ideas/record", 9007199254740991),
    ("POST", "/api/ideas/text", 2097152),
    ("POST", "/api/images", 62914560),
    ("POST", "/api/images/version", 83886080),
    ("POST", "/api/import", 47185920),
    ("POST", "/api/import/chats", 419430400),
    ("POST", "/api/import/commit", 20971520),
    ("POST", "/api/import/people-chat", 314572800),
    ("POST", "/api/import/phone-chat", 8388608),
    ("POST", "/api/import/upload", 9007199254740991),
    ("POST", "/api/join/:token", 2048),
    ("POST", "/api/join/:token/google", 1024),
    ("POST", "/api/lens/act", 29360128),
    ("POST", "/api/lens/chat", 29360128),
    ("POST", "/api/lens/shot", 29360128),
    ("POST", "/api/mini-apps", 262144),
    ("POST", "/api/mini-apps/:id/use", 1024),
    ("POST", "/api/mini-apps/:id/versions", 262144),
    ("PUT", "/api/pages/:id", 10485760),
    ("POST", "/api/pages/:id/write", 10485760),
    ("POST", "/api/part-seg/segment", 209715200),
    ("POST", "/api/pc-health/disk/rules", 2101248),
    ("POST", "/api/personas/import-file", 20971520),
    ("POST", "/api/phone/log", 1048576),
    ("PUT", "/api/plugins/:id/files/:name", 209715200),
    ("POST", "/api/projects/:id/locks/release", 2048),
    ("POST", "/api/projects/:id/locks/take", 2048),
    ("PUT", "/api/remote-desktop/default-monitor", 1024),
    ("POST", "/api/remote-desktop/google/link", 1024),
    ("POST", "/api/remote-desktop/google/signin", 8192),
    ("PUT", "/api/remote-desktop/native", 1024),
    ("POST", "/api/remote-desktop/native/measure", 1024),
    ("POST", "/api/remote-desktop/pull-window", 1024),
    ("POST", "/api/remote-desktop/wake", 1024),
    ("POST", "/api/rooms/beat", 32768),
    ("POST", "/api/rooms/edit", 32768),
    ("PUT", "/api/rust-groups/:id", 1024),
    ("POST", "/api/sheets", 8388608),
    ("PUT", "/api/sheets/:id", 8388608),
    ("POST", "/api/span-edit", 262144),
    ("POST", "/api/stremio/account", 4096),
    ("POST", "/api/stremio/letterboxd", 20971520),
    ("POST", "/api/stremio/mal", 31457280),
    ("POST", "/api/stremio/trakt", 4096),
    ("PUT", "/api/study/avatar/clip", 419430400),
    ("POST", "/api/study/courses/:id/ask-live", 1048576),
    ("POST", "/api/study/courses/:id/cards/import", 8388608),
    ("POST", "/api/study/courses/:id/clip", 1048576),
    ("POST", "/api/study/courses/:id/deck", 83886080),
    ("PUT", "/api/study/courses/:id/lectures/:lid/highlights", 2097152),
    ("POST", "/api/study/courses/:id/lectures/:lid/recording", 419430400),
    ("POST", "/api/study/courses/:id/lectures/:lid/slides", 89128960),
    ("POST", "/api/study/courses/:id/lectures/video-upload", 9007199254740991),
    ("POST", "/api/study/courses/:id/letter", 16384),
    ("POST", "/api/study/courses/:id/occlusion", 12582912),
    ("POST", "/api/study/courses/:id/palace", 65536),
    ("POST", "/api/study/courses/:id/papers/say", 262144),
    ("POST", "/api/study/courses/:id/past-exams", 4194304),
    ("PUT", "/api/study/courses/:id/project", 131072),
    ("POST", "/api/study/courses/:id/quiz/:qid/open-answers", 1048576),
    ("POST", "/api/study/courses/:id/rehearse", 262144),
    ("POST", "/api/study/courses/:id/sources", 65536),
    ("POST", "/api/study/courses/:id/sources/import", 4194304),
    ("POST", "/api/study/courses/:id/syllabus/read", 4194304),
    ("POST", "/api/study/courses/:id/tools/:tool", 1048576),
    ("POST", "/api/study/courses/:id/writing", 1048576),
    ("POST", "/api/study/english", 131072),
    ("POST", "/api/study/extract", 73400320),
    ("PUT", "/api/study/grades", 524288),
    ("POST", "/api/study/import", 83886080),
    ("POST", "/api/study/sync", 83886080),
    ("PUT", "/api/study/timetable", 262144),
    ("POST", "/api/study/timetable/photo", 16777216),
    ("POST", "/api/training/image-lora", 314572800),
    ("PUT", "/api/unity/script/layout", 2097152),
    ("POST", "/api/voice/:id/summary", 262144),
    ("POST", "/api/voice/:id/turn", 32768),
    ("POST", "/f/:token/join", 2048),
    ("POST", "/g/:token/task", 4096),
    ("POST", "/q/:token/answer", 2048),
    ("POST", "/q/:token/join", 2048),
];

/// Whether `path` is the route `pattern` names, and how many of its segments are written out.
fn fixed_parts(pattern: &str, path: &str) -> Option<usize> {
    let mut want = pattern.split('/');
    let mut got = path.split('/');
    let mut fixed = 0;
    loop {
        match (want.next(), got.next()) {
            (None, None) => return Some(fixed),
            (Some(w), Some(g)) if w.starts_with(':') && !g.is_empty() => {}
            (Some(w), Some(g)) if w == g => fixed += 1,
            _ => return None,
        }
    }
}

/// The limit for a request; `path` is without its query. A written-out segment wins over a `:name`.
pub fn body_limit(method: &str, path: &str) -> u64 {
    OWN.iter()
        .filter(|(m, _, _)| *m == method)
        .filter_map(|(_, pattern, limit)| Some((fixed_parts(pattern, path)?, *limit)))
        .max_by_key(|(fixed, _)| *fixed)
        .map_or(USUAL, |(_, limit)| limit)
}
