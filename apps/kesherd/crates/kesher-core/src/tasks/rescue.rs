//! The "ask first" failover (packages/shared/src/provider-rescue.ts; change them together): the lead chat asks the
//! owner before tasks move off a stuck provider. This is the decision and the words; it moves nothing.

use super::failover::{self, Task, MAX_QUOTA_MOVES};
use super::schedule::executor_name;

/// How long a task waits for the owner's Run before the ask is about moving it.
const NEEDS_RUN_WAIT_MS: f64 = 2.0 * 3_600_000.0;

/// One task on a provider that may be stuck.
#[derive(Debug, Clone)]
pub struct Waiting {
    /// The task as the failover sees it.
    pub task: Task,
    /// Its id.
    pub id: String,
    /// Its title.
    pub title: String,
    /// How long it has waited in its line, ms.
    pub waited_ms: f64,
}

/// Tasks that would move from one provider to another: one question to the owner.
#[derive(Debug, Clone, PartialEq)]
pub struct Proposal {
    /// Where they are.
    pub from: String,
    /// Where they would go.
    pub to: &'static str,
    why: &'static str,
    tasks: Vec<(String, String)>,
}

impl Proposal {
    /// So the same question is not asked twice for the same state.
    pub fn key(&self) -> String {
        let mut ids: Vec<&str> = self.tasks.iter().map(|(id, _)| id.as_str()).collect();
        ids.sort_unstable();
        format!("{}>{}:{}", self.from, self.to, ids.join(","))
    }
}

/// The moves proposed and the tasks that stay.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Plan {
    /// By from and to.
    pub proposals: Vec<Proposal>,
    /// The id and why of each task left where it is.
    pub held: Vec<(String, String)>,
}

fn stuck(room: &failover::Room, t: &Waiting) -> Option<&'static str> {
    if room.failing {
        Some("keeps failing")
    } else if !room.open {
        Some("is out of quota")
    } else if room.needs_tap && t.task.status == "waiting" && t.waited_ms >= NEEDS_RUN_WAIT_MS {
        Some("waits for your Run tap")
    } else {
        None
    }
}

fn blocked(t: &Task, to: &str, room: Option<&failover::Room>, hour: u32, game: bool) -> Option<String> {
    let research = t.kind.as_deref() == Some("research");
    if t.sensitive && to == "ghostcli" {
        Some("a task with sensitive words never goes to GhostCLI".into())
    } else if research && to != "gemini" {
        Some("research goes only to the free Gemini key".into())
    } else if to == "antigravity" {
        Some("nothing moves to Antigravity by itself".into())
    } else if to == "local" && (game || (8..23).contains(&hour)) {
        Some(if game { "the local model stays off while a game runs" } else { "the local model runs only from 23:00 to 08:00" }.into())
    } else {
        failover::block(t, to, room)
    }
}

impl Plan {
    /// Adds one task (`planRescue`). `room` says what an executor can do for it; `hour` is this computer's.
    pub fn add<'a>(&mut self, t: &Waiting, room: impl Fn(&str) -> Option<&'a failover::Room>, s: &failover::Settings, hour: u32, game: bool) {
        let task = &t.task;
        if !s.enabled || !matches!(task.status.as_str(), "waiting" | "queued" | "deferred-quota") || task.only_this || task.run_by == "opus" || task.moves >= MAX_QUOTA_MOVES {
            return;
        }
        let Some(why) = room(&task.run_by).and_then(|r| stuck(r, t)) else { return };
        let order = if task.run_by == "antigravity" { vec!["ghostcli"] } else { failover::order(task, s) };
        let mut first_reason = None;
        let mut best: Option<(&'static str, f64)> = None;
        for to in order.into_iter().filter(|to| *to != task.run_by && !task.left.iter().any(|l| l == to)) {
            match blocked(task, to, room(to), hour, game) {
                Some(reason) => {
                    first_reason.get_or_insert(reason);
                }
                None => {
                    let left = room(to).and_then(|r| r.left).unwrap_or(0.5);
                    if best.is_none_or(|(_, most)| left > most) {
                        best = Some((to, left));
                    }
                }
            }
        }
        let Some((to, _)) = best else {
            self.held.push((t.id.clone(), first_reason.unwrap_or_else(|| "no other provider may take it".into())));
            return;
        };
        let entry = (t.id.clone(), t.title.clone());
        match self.proposals.iter_mut().find(|p| p.from == task.run_by && p.to == to) {
            Some(p) => p.tasks.push(entry),
            None => self.proposals.push(Proposal { from: task.run_by.clone(), to, why, tasks: vec![entry] }),
        }
    }

    /// The ask for the lead chat (`rescueAsk`), or `None` when there is nothing to ask.
    pub fn ask(&self) -> Option<String> {
        if self.proposals.is_empty() {
            return None;
        }
        let lines: Vec<String> = self
            .proposals
            .iter()
            .map(|p| {
                let ids: Vec<String> = p.tasks.iter().take(5).map(|(id, title)| format!("{id} \"{}\"", title.chars().take(50).collect::<String>())).collect();
                let n = p.tasks.len();
                let more = if n > 5 { format!(", +{}", n - 5) } else { String::new() };
                format!("- {} {}: move {n} task{} to {} ({}{more}).", executor_name(&p.from), p.why, if n == 1 { "" } else { "s" }, executor_name(p.to), ids.join("; "))
            })
            .collect();
        let held: Vec<String> = self.held.iter().take(5).map(|(id, why)| format!("{id} ({why})")).collect();
        let held = if held.is_empty() { String::new() } else { format!("\nLeft where they are: {}.", held.join("; ")) };
        Some(format!("A provider is stuck. Ask the owner before moving anything:\n{}{held}\nשאל את הבעלים: להעביר את המשימות? שום דבר לא זז בלי תשובה.", lines.join("\n")))
    }
}
