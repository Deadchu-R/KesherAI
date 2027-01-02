//! Routes of the app that kesherd can answer too (K30). Each keeps the app's own path (`/api/…`); the app asks only
//! while `kesherd.enabled` is on, and answers itself on anything but a 200 (packages/core/src/kesherd-port.ts). A file
//! here holds `pub(super) static ROUTES: &[Route]`; `build.rs` finds it, so no list is edited.

use std::fmt::Write as _;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::api::{Host, Json, Request, Response, DATA_HEADER};
use crate::games_api::Games;
use crate::tools_api::{AgentTools, DocumentReader};
use crate::protocol::{self, json_response};
use crate::routing::Reply;

include!(concat!(env!("OUT_DIR"), "/port.rs"));
pub(crate) use usage_log::usage_log_of;
pub(crate) use run_records::{delete as delete_run_record, write as write_run_record, Record as RunRecord};
/// The llama.cpp routes' logic, for its host in `engines/llama_host.rs`.
#[cfg_attr(not(test), allow(unused_imports))]
pub(crate) mod llama_routes {
    pub(crate) use super::engine_llama::{answer, load_as, run, Call, Hardware, Host, Job, Paths, Reply, State};
}
pub(crate) use work_owner::{may_run as work_may_run, seat as seat_work_owner};
pub(crate) use autonomy::seat as seat_autonomy;
pub(crate) use routines::seat as seat_routines;
pub(crate) use lead_morning::seat as seat_morning;
pub(crate) use work_cards::seat as seat_work_cards;

/// The guest, share, room and lock rules [`crate::guest_front`] is built on.
pub(crate) use chat_typing::Typing;
pub(crate) use collab::{guest_label_name, guest_message, guest_tag, replies_ended, reply_denial, to_number, update_replies, LockStore, Replies, ReplyLimit, ShareTimes};
pub(crate) use guests::{guest_engine_projects, guest_name, guest_project_folder, guest_secret, reserved_guest_name, Invites, Random};
pub(crate) use scene_locks::command as lock_command;
pub(crate) use scene_rooms::Rooms;
pub(crate) use share_writes::command as share_command;

/// The same folder, however each side spells it.
fn same_folder(a: &Path, b: &Path) -> bool {
    a == b || matches!((fs::canonicalize(a), fs::canonicalize(b)), (Ok(a), Ok(b)) if a == b)
}
pub(crate) use one_list::{category_from_title, names_task_id, norm, rank as category_rank, work_list_rows, work_list_titles};

/// The prompts and answer shapes a model route's single call uses ([`crate::turns::single`]).
pub(crate) use compat_api::{anthropic_message, anthropic_tools, estimate, from_openai_messages, openai_event, openai_tools, to_agent_messages, AnthropicStream, Completion, OPENAI_DONE};
pub(crate) use git::{commit_answer, commit_asked, pr_answer, pr_asked, review_answer, review_asked};
pub(crate) use generate::{clean_inline, clean_span_answer, clean_span_partial, enough, inline_prompt, next_edit_prompt, parse_next_edit, span_edit_prompt, strip_context_echo, without_fence_lines, SpanEdit};

/// The K38 and K39 rules a hosted chat runs through ([`crate::session_host`]).
pub(crate) use library_history_ops::{FolderCheckpoints, Goals, OpenChat};
pub(crate) use chat_engine::{holding as holding_turns, on_give_back};
pub(crate) use sessions::store as chat_store;
pub use turn_chats::{seat_turns, MakeParts};
pub(crate) use turn_routes::remember;
pub(crate) use library_turns::{answer as answer_question, approval, clear as clear_queue, edit as edit_queued, move_to as move_queued, number as match_number, regenerate, resume as resume_queue, retry, send as send_message, send_queued_now, side_answer, side_messages, stop as stop_chat, unqueue, EditRefused, Gate, LiveChat, NumberMatch, Queued, Waiting};
pub(crate) use library_turns::PHONE_REFUSED;

/// The largest request body.
pub const MAX_BODY: usize = 1024 * 1024;

/// One moved route.
pub struct Route {
    /// `GET`, `POST`, `PUT` or `DELETE`.
    pub method: &'static str,
    /// The app's path; a `:name` segment matches any one segment.
    pub pattern: &'static str,
    /// Answers it.
    pub handle: fn(&Request<'_>, &dyn Host) -> Response,
}

type Params = Vec<(&'static str, String)>;

/// The `:name` values when the path fits the pattern.
fn fits(pattern: &'static str, path: &str) -> Option<Params> {
    let mut params = Vec::new();
    let mut segments = path.split('/');
    for want in pattern.split('/') {
        let got = segments.next()?;
        match want.strip_prefix(':') {
            Some(name) if !got.is_empty() => params.push((name, protocol::form_decode(&got.replace('+', "%2B"))?)),
            _ if want == got => {}
            _ => return None,
        }
    }
    segments.next().is_none().then_some(params)
}

/// The route for a request: of the patterns that fit, the one with the fewest `:name` segments. `Err(true)` when the path
/// is known with other methods only.
fn find<'a>(routes: impl Iterator<Item = &'a Route>, method: &str, path: &str) -> Result<(&'a Route, Params), bool> {
    let mut known = false;
    let mut best: Option<(&Route, Params)> = None;
    for route in routes {
        let Some(params) = fits(route.pattern, path) else { continue };
        known = true;
        if route.method == method && best.as_ref().is_none_or(|(_, b)| params.len() < b.len()) {
            best = Some((route, params));
        }
    }
    best.ok_or(known)
}

/// The header of the events a route told: percent-encoded JSON, `[[name, data], …]`.
const EVENTS_HEADER: &str = "X-Kesher-Events";
/// More than this would not fit the app's header limit: the events then go without their data.
const MAX_EVENTS: usize = 8 * 1024;
/// How long a slow reader of a file may leave one write waiting.
const FILE_WRITE: Duration = Duration::from_secs(120);

/// The app's data folder of this request, and the events its route told.
struct RequestHost {
    data: Option<PathBuf>,
    events: Mutex<Vec<(String, Json)>>,
    games: Option<Arc<dyn Games>>,
    tools: Option<Arc<dyn AgentTools>>,
}

impl Host for RequestHost {
    fn games(&self) -> Option<&dyn Games> {
        self.games.as_deref()
    }
    fn documents(&self) -> Option<&dyn DocumentReader> {
        match self.tools.as_deref() {
            Some(tools) => Some(tools),
            None => None,
        }
    }
    fn data_dir(&self) -> Option<&Path> {
        self.data.as_deref()
    }
    fn event(&self, name: &str, data: &Json) {
        if let Ok(mut events) = self.events.lock() {
            events.push((name.to_string(), data.clone()));
        }
    }
}

/// A header's value as a full path, percent-encoded as `encodeURIComponent` writes it.
pub(super) fn header_path(head: &protocol::Request, name: &str) -> Option<PathBuf> {
    head.header(name).and_then(|v| protocol::form_decode(&v.replace('+', "%2B"))).map(PathBuf::from).filter(|p| p.is_absolute())
}

/// A header's value, percent-encoded as `encodeURIComponent` writes it.
pub(super) fn header_text(head: &protocol::Request, name: &str) -> Option<String> {
    head.header(name).and_then(|v| protocol::form_decode(&v.replace('+', "%2B")))
}

/// The header the app names a folder it has already found and checked in.
const FOLDER_HEADER: &str = "x-kesher-folder";

/// The folder of [`FOLDER_HEADER`], when it is one.
pub(super) fn folder(req: &Request<'_>) -> Option<PathBuf> {
    header_path(req.head, FOLDER_HEADER).filter(|dir| dir.is_dir())
}

/// The file at a relative path of plain parts (`/` between them), only when it really is a file inside the folder.
/// `None` for any other spelling, which the app resolves (or refuses) itself.
pub(crate) fn inside_file(dir: &Path, rel: &str) -> Option<(PathBuf, fs::Metadata)> {
    let plain = |part: &str| !matches!(part, "" | "." | "..") && !part.ends_with(['.', ' ']) && !part.contains(['\\', ':', '\0']);
    if !rel.split('/').all(plain) {
        return None;
    }
    let real = fs::canonicalize(dir.join(rel)).ok()?;
    if !real.starts_with(fs::canonicalize(dir).ok()?) || crate::guard::secret(&real) {
        return None;
    }
    let meta = fs::metadata(&real).ok()?;
    meta.is_file().then_some((real, meta))
}

fn events_header(events: &[(String, Json)]) -> String {
    if events.is_empty() {
        return String::new();
    }
    let encode = |with_data: bool| {
        let list = events.iter().map(|(name, data)| Json::Arr(vec![Json::text(name), if with_data { data.clone() } else { Json::Null }]));
        let mut out = String::new();
        for b in Json::Arr(list.collect()).write().bytes() {
            if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                out.push(char::from(b));
            } else {
                let _ = write!(out, "%{b:02X}");
            }
        }
        out
    };
    let full = encode(true);
    format!("{EVENTS_HEADER}: {}\r\n", if full.len() > MAX_EVENTS { encode(false) } else { full })
}

/// Writes a route's answer: its JSON, or its file's bytes.
fn send(stream: &mut TcpStream, response: &Response, events: &[(String, Json)]) {
    let extra = events_header(events);
    let json = |status: u16, body: &str| json_response(status, body).replacen("\r\n", &format!("\r\n{extra}"), 1);
    if let Some((content_type, data)) = response.bytes.as_deref() {
        let head = format!("HTTP/1.1 200 OK\r\n{extra}Content-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n", data.len());
        let _ = stream.set_write_timeout(Some(FILE_WRITE));
        if stream.write_all(head.as_bytes()).is_ok() {
            let _ = stream.write_all(data);
        }
        return;
    }
    let Some(answer) = &response.file else {
        let _ = stream.write_all(json(response.status, &response.body).as_bytes());
        return;
    };
    let Some((file, length)) = fs::File::open(&answer.path).ok().and_then(|f| f.metadata().ok().map(|m| (f, m.len()))) else {
        let _ = stream.write_all(json(503, &Response::declined().body).as_bytes());
        return;
    };
    let disposition = answer.disposition.as_ref().map(|d| format!("Content-Disposition: {d}\r\n")).unwrap_or_default();
    let head = format!("HTTP/1.1 200 OK\r\n{extra}Content-Type: {}\r\nContent-Length: {length}\r\n{disposition}Cache-Control: no-store\r\nConnection: close\r\n\r\n", answer.content_type);
    let _ = stream.set_write_timeout(Some(FILE_WRITE));
    if stream.write_all(head.as_bytes()).is_ok() {
        // A file that shrank meanwhile ends short of the length, so the app sees a broken answer.
        let _ = std::io::copy(&mut file.take(length), stream);
    }
}

/// The item stores kesherd can own (SD-43): a canvas or a deck with pictures is bigger than the usual body.
const ITEM_ROUTES: [&str; 8] = ["/store/canvas/:id", "/store/design-proposal/:id", "/store/sheet/:id", "/store/deck/:id", "/store/page/:id", "/store/idea/:id", "/store/course/:id", "/store/file/:name"];

/// The largest body a route takes: a chat is bigger than anything else sent.
fn max_body(route: &Route) -> usize {
    // A hosted chat's `append` and `replace` carry its messages; the settings file can grow past the usual size.
    if route.pattern.starts_with("/store/chat/") || route.pattern.starts_with("/store/run-record/") || route.pattern.starts_with("/v1/sessions/") || route.pattern == "/v1/settings-owner/write" {
        chat_owner::MAX_CHAT_BODY
    } else if ITEM_ROUTES.contains(&route.pattern) {
        store_file::MAX_ITEM
    } else {
        MAX_BODY
    }
}

/// The answer of a moved route; `None` when no route has this path. The caller has checked the browser and the token.
pub(crate) fn reply(head: &protocol::Request) -> Option<Reply> {
    let routes = ROUTES.iter().flat_map(|module| module.iter());
    let (route, params) = match find(routes, &head.method, &head.path) {
        Ok(found) => found,
        Err(false) => return None,
        Err(true) => return Some(crate::routing::error_json(405, "not this method")),
    };
    // A chunked body is not read here: the route must not take it for an empty one (the app's server reads it).
    if head.header("transfer-encoding").is_some() {
        return Some(crate::routing::error_json(400, "a Content-Length is required"));
    }
    let length = match head.header("content-length").map(str::parse::<usize>) {
        None => 0,
        Some(Ok(length)) if length <= max_body(route) => length,
        _ => return Some(crate::routing::error_json(400, "the body is too long")),
    };
    let data = header_path(head, DATA_HEADER);
    let head = head.clone();
    Some(Reply::Answer(
        length,
        Box::new(move |body, stream, status| {
            let host = RequestHost { data, events: Mutex::default(), games: status.games.clone(), tools: status.tools.clone() };
            let response = (route.handle)(&Request { head: &head, params, body: body.to_vec() }, &host);
            let events = host.events.lock().map(|e| e.clone()).unwrap_or_default();
            send(stream, &response, &events);
        }),
    ))
}

/// The lines of a golden fixture (`include_str!`d by a library's own test), each as (function, `in`, `out`, line).
#[cfg(test)]
pub(super) fn golden(text: &'static str) -> impl Iterator<Item = (String, Json, Json, &'static str)> {
    text.lines().map(|line| {
        let case = Json::parse(line).expect("a JSON line");
        let take = |k: &str| case.get(k).cloned().unwrap_or(Json::Null);
        (take("fn").as_str().expect("fn").to_string(), take("in"), take("out"), line)
    })
}

/// A value with every object's members in name order, for comparisons where the order is never sent.
#[cfg(test)]
pub(super) fn sorted(value: &Json) -> Json {
    match value {
        Json::Arr(a) => Json::Arr(a.iter().map(sorted).collect()),
        Json::Obj(members) => {
            let mut members: Vec<(String, Json)> = members.iter().map(|(k, v)| (k.clone(), sorted(v))).collect();
            members.sort_by(|a, b| a.0.cmp(&b.0));
            Json::Obj(members)
        }
        other => other.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn none(_: &Request<'_>, _: &dyn Host) -> Response {
        Response::declined()
    }

    #[test]
    fn a_chunked_body_is_never_taken_for_an_empty_one() {
        let head = protocol::parse_request(b"GET /api/history HTTP/1.1\r\nTransfer-Encoding: chunked").unwrap();
        assert!(matches!(reply(&head), Some(Reply::Json(400, _))));
    }

    #[test]
    fn events_ride_in_one_header_line() {
        assert_eq!(events_header(&[]), "");
        assert_eq!(events_header(&[("a b".into(), Json::Null)]), "X-Kesher-Events: %5B%5B%22a%20b%22%2Cnull%5D%5D\r\n");
    }

    #[test]
    fn a_file_is_reached_only_by_a_plain_path_inside_the_folder() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        assert!(inside_file(dir, "src/lib.rs").is_some());
        for bad in ["src", "../kesher-core/src/lib.rs", "src//lib.rs", "src\\lib.rs", "/etc/hosts", "src/./lib.rs", "src/lib.rs."] {
            assert!(inside_file(dir, bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn paths_fit_their_patterns() {
        static TABLE: [Route; 2] = [Route { method: "GET", pattern: "/api/x/:kind", handle: none }, Route { method: "GET", pattern: "/api/x/all", handle: none }];
        let found = |method, path| find(TABLE.iter(), method, path).map(|(r, p)| (r.pattern, p));
        assert_eq!(found("GET", "/api/x/all"), Ok(("/api/x/all", vec![])), "the literal one wins");
        assert_eq!(found("GET", "/api/x/a%20b+c"), Ok(("/api/x/:kind", vec![("kind", "a b+c".to_string())])));
        assert_eq!(found("POST", "/api/x/all"), Err(true));
        for path in ["/api/x", "/api/x/", "/api/x/a/b", "/api/x/%zz", "/api/y/a"] {
            assert_eq!(found("GET", path), Err(false), "{path}");
        }
    }
}
