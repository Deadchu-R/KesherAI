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

#[cfg(test)]
mod tests {
    use super::*;

    fn task(id: &str, v: &str) -> Value {
        Value::Obj(vec![
            ("id".to_string(), Value::text(id)),
            ("v".to_string(), Value::text(v)),
        ])
    }

    fn rest() -> Value {
        Value::Obj(vec![])
    }

    #[test]
    fn short_hash_is_stable_and_distinct() {
        assert_eq!(short_hash("same"), short_hash("same"));
        assert_ne!(short_hash("one"), short_hash("two"));
        assert_eq!(short_hash("anything").len(), 22);
    }

    #[test]
    fn with_fields_keeps_only_the_listed_fields() {
        assert_eq!(with_fields("{}", "\"a\":1"), "{\"a\":1}");
        assert_eq!(with_fields("{\"x\":1}", "\"a\":1"), "{\"x\":1,\"a\":1}");
    }

    #[test]
    fn first_call_without_since_returns_all_tasks() {
        let mut deltas = InboxDeltas::new(16);
        let answer = deltas.answer(&rest(), &[task("a", "1"), task("b", "1")], None);
        assert!(!answer.delta);
        assert!(answer.body.contains("\"id\":\"a\""));
        assert!(answer.body.contains("\"id\":\"b\""));
    }

    #[test]
    fn second_call_with_the_returned_point_returns_only_changed_tasks() {
        let mut deltas = InboxDeltas::new(16);
        let first = deltas.answer(&rest(), &[task("a", "1"), task("b", "1")], None);
        let second = deltas.answer(&rest(), &[task("a", "1"), task("b", "2")], Some(&first.rev));
        assert!(second.delta);
        assert!(second.body.contains("\"id\":\"b\""));
        assert!(!second.body.contains("\"id\":\"a\""));
    }

    #[test]
    fn unknown_since_returns_the_full_list() {
        let mut deltas = InboxDeltas::new(16);
        let _ = deltas.answer(&rest(), &[task("a", "1")], None);
        let answer = deltas.answer(&rest(), &[task("a", "1"), task("b", "1")], Some("no-such-rev"));
        assert!(!answer.delta);
        assert!(answer.body.contains("\"id\":\"a\""));
        assert!(answer.body.contains("\"id\":\"b\""));
    }

    #[test]
    fn points_older_than_keep_are_dropped() {
        let mut deltas = InboxDeltas::new(2);
        let first = deltas.answer(&rest(), &[task("a", "1")], None);
        let _ = deltas.answer(&rest(), &[task("a", "2")], None);
        let _ = deltas.answer(&rest(), &[task("a", "3")], None);
        // The first point fell out of the ring of two, so it is unknown again.
        let answer = deltas.answer(&rest(), &[task("a", "3")], Some(&first.rev));
        assert!(!answer.delta);
        assert!(answer.body.contains("\"id\":\"a\""));
    }
}
