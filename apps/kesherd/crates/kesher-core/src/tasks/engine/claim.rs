//! The shared claim list around a start (docs/INBOX.md): `withSharedClaim`, `holdsItem` and `settleClaims` of
//! packages/core/src/inbox-runner.ts, over [`crate::claim_list`]; change them together. Without a list on the inbox
//! branch nothing here does anything.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use super::{locked, set, word, Host, TaskEngine};
use crate::claim_list::{claim_item, part_id_of, Answer, ClaimList, Info, CLAIM_LEASE_MS};
use crate::json::Value;
use crate::tasks::api::TaskLines;
use crate::tasks::app_link::Unanswered;
use crate::tasks::state::Refusal;
use crate::work::claims::{claim_list, ClaimHost};
use crate::work::{now_ms, AppPort};

/// The list's view of the engine's host: only its settings.
struct Settings(Arc<dyn Host>);

impl AppPort for Settings {
    fn copy(&self) -> Option<Value> {
        Some(Value::Obj(vec![("settings".into(), self.0.settings())]))
    }
    fn tell(&self, _name: &str, _args: Value) -> bool {
        false
    }
    fn ask(&self, _name: &str, _args: Value) -> Result<Value, Unanswered> {
        Err(Unanswered::Closed)
    }
}

#[derive(Default)]
struct Items {
    /// Taken by this engine.
    mine: HashSet<String>,
    /// Starts still being decided: never closed meanwhile.
    starting: Vec<String>,
}

#[derive(Default)]
pub(super) struct Claims {
    items: Mutex<Items>,
    /// Held through each write, so a claim is never closed between its check and its end.
    turn: Mutex<()>,
    settling: AtomicBool,
}

/// What the list says about a start.
pub(super) enum Claimed<'a> {
    /// Start; keep this until the start is over.
    Go(Option<Starting<'a>>),
    /// Another holds the item: the note for [`TaskEngine::taken`].
    Taken(String),
    /// The claim could not be written, so it is not held.
    Unwritten,
}

pub(super) struct Starting<'a> {
    engine: &'a TaskEngine,
    item: String,
}

impl Drop for Starting<'_> {
    fn drop(&mut self) {
        let mut items = locked(&self.engine.claims.items);
        if let Some(at) = items.starting.iter().position(|i| *i == self.item) {
            items.starting.remove(at);
        }
        drop(items);
        // The run may have ended, or never begun, while the item was still marked as starting.
        if !locked(&self.engine.claims.items).mine.is_empty() {
            // A read: it looks for claims that are over.
            let _ = self.engine.tasks();
        }
    }
}

/// The tasks that keep an item taken: running, asking, or on self-work's board.
fn holds_item(t: &Value) -> bool {
    matches!(word(t, "status"), "running" | "needs-approval" | "waiting-batch")
        || (word(t, "runBy") == "local" && word(t, "status") == "queued" && matches!(word(t, "boardState"), "open" | "claimed"))
}

/// A task's item in the claim list; research and design tasks build nothing, so they never take a part.
fn item_of(id: &str, t: &Value) -> String {
    claim_item(id, if matches!(word(t, "kind"), "research" | "design") { "" } else { word(t, "title") })
}

/// "Part X is built on branch Y, so it was not started", in Hebrew and English.
fn taken_text(item: &str, state: &str, by: &str, branch: Option<&str>) -> String {
    let (he, en) = match state {
        "merged" => ("כבר מוזג", "already merged"),
        "built" => ("כבר נבנה (עוד לא מוזג)", "already built (not merged yet)"),
        _ => ("נמצא בעבודה", "being built"),
    };
    let by: String = by.chars().take(40).collect();
    let branch: Option<String> = branch.map(|b| b.chars().take(100).collect());
    let on_he = branch.as_ref().map_or("(לא נרשם ענף)".to_string(), |b| format!("בענף {b}"));
    let on_en = branch.as_ref().map_or("(no branch recorded)".to_string(), |b| format!("on branch {b}"));
    format!("החלק {item} {he} {on_he} אצל {by}, לכן לא התחילה. / Part {item} is {en} {on_en} by {by}, so it was not started.")
}

fn of_item<'a>(tasks: &'a [Value], item: &'a str) -> impl Iterator<Item = &'a Value> {
    tasks.iter().filter(move |t| item_of(word(t, "id"), t) == item)
}

fn started(t: &Value) -> f64 {
    t.get("startedAt").and_then(Value::as_f64).unwrap_or(0.0)
}

impl TaskEngine {
    fn claim_list(&self) -> ClaimList<ClaimHost> {
        claim_list(Arc::new(Settings(Arc::clone(&self.host))), Arc::clone(&self.git), self.host.claim_holder().unwrap_or_default())
    }

    /// Takes the task's item before it starts.
    pub(super) fn claim_start(&self, id: &str) -> Result<Claimed<'_>, Refusal> {
        let list = self.claim_list();
        let task = self.task(id)?;
        let item = item_of(id, &task);
        // A part turns the list on by itself: its claim makes `claims/` on the inbox branch.
        if !list.enabled() && !(part_id_of(&item).is_some() && list.branch_there()) {
            return Ok(Claimed::Go(None));
        }
        let turn = locked(&self.claims.turn);
        locked(&self.claims.items).starting.push(item.clone());
        let starting = Starting { engine: self, item: item.clone() };
        let got = if list.holder().is_empty() { Err("the app sent no name for this computer".to_string()) } else { list.claim(&item, Info { branch: word(&task, "branch"), task: id }) };
        let out = match got {
            Ok(Answer::Ok) => {
                locked(&self.claims.items).mine.insert(item);
                drop(turn);
                return Ok(Claimed::Go(Some(starting)));
            }
            Ok(Answer::Taken { by, item, state, branch }) => Claimed::Taken(taken_text(&item, &state, &by, branch.as_deref())),
            Err(why) => {
                eprintln!("[tasks] {id} not started, the claim could not be written: {}", why.chars().take(200).collect::<String>());
                Claimed::Unwritten
            }
        };
        drop(turn);
        Ok(out)
    }

    /// Another holds the item: the task leaves the queue with a note.
    pub(super) fn taken(&self, id: &str, note: &str) -> Result<(), Refusal> {
        locked(&self.scheduler).lines.remove(id);
        self.change(|st| {
            if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                set(t, "unqueued", Value::Bool(true));
                set(t, "note", Value::text(note));
            }
            Ok(())
        })?;
        self.host.changed(&self.task(id)?);
        Ok(())
    }

    /// Whether a claim of this engine's has no task left that keeps it.
    pub(super) fn claim_over(&self, tasks: &[Value]) -> bool {
        let items = locked(&self.claims.items);
        items.mine.iter().any(|item| !items.starting.contains(item) && !of_item(tasks, item).any(holds_item))
    }

    /// [`Self::settle_claims`] on a thread of its own, one at a time.
    pub(super) fn settle_soon(&self) {
        let Some(engine) = self.me.upgrade() else { return };
        if !self.claims.settling.swap(true, Ordering::SeqCst) {
            std::thread::spawn(move || {
                engine.settle_claims();
                engine.claims.settling.store(false, Ordering::SeqCst);
            });
        }
    }

    /// Ends this computer's claims whose run is over (done, or free again), and renews the ones still running.
    pub(super) fn settle_claims(&self) {
        let list = self.claim_list();
        if list.holder().is_empty() || !list.enabled() {
            return;
        }
        for entry in list.held() {
            let item = word(&entry, "item");
            let _turn = locked(&self.claims.turn);
            if locked(&self.claims.items).starting.iter().any(|i| i == item) {
                continue;
            }
            // Not through `change`, which would ask for another settle.
            let Ok(tasks) = self.queue.transact(self.host.now(), |st| Ok(st.tasks().to_vec())) else { return };
            let task = word(&entry, "task");
            let same = || of_item(&tasks, item).filter(move |t| task.is_empty() || word(t, "id") == task);
            let done = if same().any(holds_item) {
                if entry.get("until").and_then(Value::as_f64).unwrap_or(0.0) - now_ms() >= CLAIM_LEASE_MS / 2.0 {
                    continue;
                }
                list.claim(item, Info { branch: "", task })
            } else {
                // The latest run of the item decides.
                let last = same().reduce(|a, b| if started(b) > started(a) { b } else { a });
                let state = match last {
                    Some(t) if t.get("built").is_some() => "merged",
                    Some(t) if word(t, "status") == "done" || matches!(t.get("pushed"), Some(Value::Bool(true))) => "built",
                    _ => "open",
                };
                let out = list.finish(item, state, Info { branch: last.map_or("", |t| word(t, "branch")), task: "" });
                if out.is_ok() {
                    locked(&self.claims.items).mine.remove(item);
                }
                out
            };
            if let Err(why) = done {
                eprintln!("[tasks] claim list: {}", why.chars().take(200).collect::<String>());
                return;
            }
        }
    }
}
