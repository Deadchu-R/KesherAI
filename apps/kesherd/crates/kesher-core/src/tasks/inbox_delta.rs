//! Only the changed tasks in `GET /api/task-inbox` (K11): packages/core's `inbox-delta.ts`. A poll that names the state
//! it has (`since`) gets only the tasks that changed, and the order when the list's order or membership changed.

use std::collections::{HashMap, VecDeque};

use crate::json::Value;
use crate::websocket::{base64, sha1};

/// One remembered state: its tag, each task's hash and the list order.
struct Snapshot {
    rev: String,
    hashes: HashMap<String, String>,
    order: Vec<String>,
}

/// The answer to one poll.
#[derive(Clone, Debug, PartialEq)]
pub struct InboxAnswer {
    /// The JSON to send.
    pub body: String,
    /// The state's tag (also in the body as `rev`).
    pub rev: String,
    /// Whether the body holds only the changed tasks.
    pub delta: bool,
}

/// SHA-1 as base64url, 22 characters.
fn short_hash(s: &str) -> String {
    base64(&sha1(s.as_bytes())).replace('+', "-").replace('/', "_").chars().filter(|c| *c != '=').take(22).collect()
}

/// Adds already-written fields to a written object.
fn with_fields(object: &str, fields: &str) -> String {
    if object == "{}" { format!("{{{fields}}}") } else { format!("{},{fields}}}", &object[..object.len() - 1]) }
}

/// The last states of the task list. One per server.
pub struct InboxDeltas {
    ring: VecDeque<Snapshot>,
    keep: usize,
}

impl Default for InboxDeltas {
    fn default() -> InboxDeltas {
        InboxDeltas::new(16)
    }
}

impl InboxDeltas {
    /// Remembers up to `keep` states.
    pub fn new(keep: usize) -> InboxDeltas {
        InboxDeltas { ring: VecDeque::new(), keep }
    }

    /// The answer for a poll. `rest` is the state without its tasks (an object without `tasks`, `rev` or `delta`);
    /// `tasks` are the light tasks in list order, each an object with an `id`; `since` is the `rev` the client has.
    pub fn answer(&mut self, rest: &Value, tasks: &[Value], since: Option<&str>) -> InboxAnswer {
        let jsons: Vec<String> = tasks.iter().map(Value::write).collect();
        let order: Vec<String> = tasks.iter().map(|t| t.get("id").and_then(Value::as_str).unwrap_or_default().to_string()).collect();
        let hashes: HashMap<String, String> = order.iter().zip(&jsons).map(|(id, j)| (id.clone(), short_hash(j))).collect();
        let rest = rest.write();
        let listed: Vec<String> = order.iter().map(|id| format!("{id}:{}", hashes[id])).collect();
        let rev = short_hash(&format!("{rest}\n{}", listed.join(",")));
        let quoted = Value::text(rev.clone()).write();
        let since = since.filter(|s| !s.is_empty());
        let old = since.and_then(|s| self.ring.iter().find(|x| x.rev == s));
        let answer = match old {
            None => InboxAnswer { body: with_fields(&rest, &format!("\"tasks\":[{}],\"rev\":{quoted}", jsons.join(","))), rev: rev.clone(), delta: false },
            Some(old) => {
                let changed: Vec<&str> = jsons.iter().zip(&order).filter(|(_, id)| old.hashes.get(*id) != hashes.get(*id)).map(|(j, _)| j.as_str()).collect();
                let mut delta = vec![("since".to_string(), Value::text(since.unwrap_or_default()))];
                if old.order != order {
                    delta.push(("order".to_string(), Value::Arr(order.iter().map(|id| Value::text(id.clone())).collect())));
                }
                let fields = format!("\"tasks\":[{}],\"rev\":{quoted},\"delta\":{}", changed.join(","), Value::Obj(delta).write());
                InboxAnswer { body: with_fields(&rest, &fields), rev: rev.clone(), delta: true }
            }
        };
        if !self.ring.iter().any(|x| x.rev == rev) {
            self.ring.push_back(Snapshot { rev, hashes, order });
            if self.ring.len() > self.keep {
                self.ring.pop_front();
            }
        }
        answer
    }
}
