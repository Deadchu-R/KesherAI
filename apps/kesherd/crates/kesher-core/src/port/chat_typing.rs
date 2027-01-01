//! Who is typing in a shared chat (K44), as `ChatLive` (packages/core/src/shared-chat.ts) keeps it; change both sides
//! together. Like the scene rooms nothing is a file: this is the one holder while the app asks here
//! (packages/core/src/typing-holder.ts). The app decides who asks and names them; nothing here is a path. The answer
//! being written stays in the app, which runs the model's turn.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::api::{Host, Json, Request, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/store/typing", handle: |req, host| change(req, host).unwrap_or_else(Response::declined) }];

/// The typing key of the chat's owner (`OWNER_TYPING`).
const OWNER: &str = "owner:";
/// The least between two beats of one person, and how long a beat shows.
const BEAT_MS: f64 = 1000.0;
const SHOWN_MS: f64 = 5000.0;
const NAMES: usize = 5;

struct Typist {
    who: String,
    name: String,
    until: f64,
}

/// One app's chats; each list in the order its people started, as the app's `Map` keeps them.
#[derive(Default)]
pub(crate) struct Typing {
    chats: HashMap<String, Vec<Typist>>,
    last: HashMap<(String, String), f64>,
}

impl Typing {
    fn beat(&mut self, chat: &str, who: &str, name: &str, now: f64) -> bool {
        // An older beat no longer limits anything.
        self.last.retain(|_, at| now - *at < BEAT_MS);
        let key = (chat.to_string(), who.to_string());
        if self.last.contains_key(&key) {
            return false;
        }
        self.last.insert(key, now);
        let list = self.chats.entry(chat.into()).or_default();
        let typist = Typist { who: who.into(), name: name.into(), until: now + SHOWN_MS };
        match list.iter_mut().find(|t| t.who == who) {
            Some(old) => *old = typist,
            None => list.push(typist),
        }
        true
    }

    fn stop(&mut self, chat: &str, who: &str) {
        if let Some(list) = self.chats.get_mut(chat) {
            list.retain(|t| t.who != who);
        }
    }

    /// The names typing (not `except`, not the owner) and whether the owner is.
    fn read(&mut self, chat: &str, except: Option<&str>, now: f64) -> (Vec<String>, bool) {
        let Some(list) = self.chats.get_mut(chat) else { return (Vec::new(), false) };
        list.retain(|t| t.until > now);
        let names = list.iter().filter(|t| t.who != OWNER && Some(t.who.as_str()) != except).map(|t| t.name.clone()).take(NAMES).collect();
        (names, list.iter().any(|t| t.who == OWNER))
    }

    /// `{"op": "beat"|"stop"|"read", "chat", …}`.
    pub(crate) fn command(&mut self, body: &Json, now: f64) -> Option<Json> {
        let text = |key: &str| body.get(key).and_then(Json::as_str);
        let chat = text("chat")?;
        let ok = |ok: bool| Json::Obj(vec![("ok".into(), Json::Bool(ok))]);
        match text("op")? {
            "beat" => Some(ok(self.beat(chat, text("who")?, text("name")?, now))),
            "stop" => {
                self.stop(chat, text("who")?);
                Some(ok(true))
            }
            "read" => {
                let (names, owner) = self.read(chat, text("except"), now);
                Some(Json::Obj(vec![("typing".into(), Json::Arr(names.iter().map(Json::text).collect())), ("owner".into(), Json::Bool(owner))]))
            }
            _ => None,
        }
    }
}

fn all() -> MutexGuard<'static, HashMap<PathBuf, Typing>> {
    static ALL: OnceLock<Mutex<HashMap<PathBuf, Typing>>> = OnceLock::new();
    ALL.get_or_init(Mutex::default).lock().unwrap_or_else(PoisonError::into_inner)
}

fn change(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let body = req.json()?;
    let data = host.data_dir()?.to_path_buf();
    let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_millis() as f64;
    Some(Response::ok(&all().entry(data).or_default().command(&body, now)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_beat_a_second_shown_for_five_in_the_order_people_started() {
        let mut t = Typing::default();
        assert!(t.beat("c", "a", "Dana", 0.0));
        assert!(!t.beat("c", "a", "Dana", 999.0));
        assert!(t.beat("c", "b", "Noa", 10.0));
        assert!(t.beat("c", OWNER, "", 20.0));
        assert!(t.beat("c", "a", "Dana", 1000.0));
        assert_eq!(t.read("c", None, 1001.0), (vec!["Dana".to_string(), "Noa".to_string()], true));
        assert_eq!(t.read("c", Some("a"), 1001.0), (vec!["Noa".to_string()], true));
        t.stop("c", OWNER);
        assert_eq!(t.read("c", None, 5500.0), (vec!["Dana".to_string()], false));
        assert_eq!(t.read("other", None, 0.0), (Vec::new(), false));
    }
}
