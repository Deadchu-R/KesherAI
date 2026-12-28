//! The engine's Run asks and the notes of the Antigravity slot, as `makeAsk`, `askNote`, `noteClosedAsks` and
//! `slotFreed` of packages/core/src/inbox-runner.ts: change them together. The scheduler decides; this file tells.

use super::runs::object;
use super::{locked, word, TaskEngine};
use crate::json::Value;
use crate::tasks::api::FreedNote;
use crate::tasks::gate::RunDecision;
use crate::tasks::schedule::{Action, How, Settings};
use crate::tasks::state::{Refusal, State};

/// The ids of the Run asks that are open.
pub(super) fn open_asks(st: &State) -> Vec<String> {
    st.tasks().iter().filter_map(|t| t.get("runAsk").map(|a| word(a, "requestId").to_string())).collect()
}

impl TaskEngine {
    /// Hebrew unless the user chose English.
    pub(super) fn he_unless_english(&self, he: &'static str, en: &'static str) -> &'static str {
        if self.host.english() {
            en
        } else {
            he
        }
    }

    /// English unless the user chose Hebrew.
    pub(super) fn en_unless_hebrew(&self, he: &'static str, en: &'static str) -> &'static str {
        if self.host.hebrew() {
            he
        } else {
            en
        }
    }

    /// Tells the app which asks are gone since the last change.
    pub(super) fn tell_closed(&self, open: Vec<String>) {
        let closed: Vec<String> = {
            let mut asks = locked(&self.asks);
            let closed = asks.iter().filter(|a| !open.contains(a)).cloned().collect();
            *asks = open;
            closed
        };
        if !closed.is_empty() {
            self.host.asks_closed(&closed);
        }
    }

    /// The card of a task's open Run ask. A new task's push has no `phone` of its own (the burst's).
    pub(super) fn tell_ask(&self, id: &str, new_task: bool) -> Result<(), Refusal> {
        let task = self.task(id)?;
        let Some(ask) = task.get("runAsk") else { return Ok(()) };
        let claude = word(&task, "runBy") == "claude";
        let title = word(&task, "title");
        let mut note = vec![];
        if claude {
            note.push(("notify", Value::text(self.en_unless_hebrew("✳ להריץ את המשימה ב-Claude Code?", "✳ Run this task in Claude Code?"))));
            note.push(("body", Value::Str(format!("{id}: {title} · {}", self.en_unless_hebrew("על חשבון המכסה שלך ב-Claude", "uses your Claude limits")))));
        } else {
            let left = ask.get("left").and_then(Value::as_f64).unwrap_or_default();
            let left = if self.host.hebrew() { format!("נשארו {left} להיום") } else { format!("{left} left today") };
            note.push(("notify", Value::text(self.en_unless_hebrew("✦ להריץ את המשימה ב-Antigravity?", "✦ Run this task in Antigravity?"))));
            note.push(("body", Value::Str(format!("{id}: {title} · {left}"))));
        }
        note.push(("path", Value::Str(format!("#/task-inbox/{id}"))));
        let card = vec![("requestId", Value::text(word(ask, "requestId"))), ("question", Value::text(title)), ("until", ask.get("until").cloned().unwrap_or(Value::Null))];
        note.push(("ask", object(card)));
        if !new_task {
            note.push(("phone", Value::Bool(true)));
        }
        self.host.note(&object(note));
        Ok(())
    }

    /// The one note of a freed Antigravity slot.
    pub(super) fn tell_freed(&self, note: &FreedNote, ended: &str) -> Result<(), Refusal> {
        let done = self.task(ended).is_ok_and(|t| word(&t, "status") == "done");
        self.host.note(&object(vec![
            ("notify", Value::text(&note.title)),
            ("body", Value::text(&note.body)),
            ("path", Value::text("#/task-inbox")),
            ("kind", Value::text(if done { "run-done" } else { "run-failed" })),
            ("ref", Value::Str(format!("agy-{ended}"))),
            ("phone", Value::Bool(true)),
            ("category", Value::text("bigTasks")),
        ]));
        Ok(())
    }

    /// Does what the scheduler left, one start after the other, so work folders are made in the lines' order.
    pub(super) fn act(&self, actions: Vec<Action>) -> Result<(), Refusal> {
        for action in actions {
            match action {
                Action::Start { id, run_by, quiet } => match run_by.as_str() {
                    "codex" => self.start_codex(&id)?,
                    "antigravity" => self.start_agy(&id, quiet)?,
                    // Claude Code runs are not built: the task waits.
                    _ => self.not_started(&id, "kesherd does not run this agent yet")?,
                },
                Action::Ask { id, quiet: false } => self.tell_ask(&id, false)?,
                Action::Freed { note, ended, .. } => self.tell_freed(&note, &ended)?,
                _ => {}
            }
        }
        Ok(())
    }

    /// Runs one step of the scheduler on the file, then what it left.
    pub(super) fn scheduled<R>(&self, f: impl FnOnce(&mut crate::tasks::schedule::Scheduler, &mut State, &Settings, &crate::tasks::schedule::Facts) -> Result<R, Refusal>) -> Result<R, Refusal> {
        let settings = Settings::from_value(&self.host.settings());
        let facts = self.facts();
        let (out, actions) = {
            let mut scheduler = locked(&self.scheduler);
            // A refusal is an answer: what the press already changed is saved.
            let out = self.change(|st| Ok(f(&mut scheduler, st, &settings, &facts)));
            (out, scheduler.take_actions())
        };
        self.act(actions)?;
        out?
    }

    /// Run: `here` is this computer; `by` the device that answered for it.
    pub(super) fn run_task(&self, id: &str, how: How) -> Result<Value, Refusal> {
        self.scheduled(|scheduler, st, s, f| scheduler.run(st, s, f, id, &how).map_or(Ok(()), Err))?;
        self.task(id)
    }

    /// "Ask me again".
    pub(super) fn ask_again(&self, id: &str) -> Result<Value, Refusal> {
        self.scheduled(|scheduler, st, s, f| scheduler.ask_run(st, s, f, id))?;
        self.task(id)
    }

    /// The answer to a Run ask; `null` when it is no longer open.
    pub(super) fn answer_run(&self, request: &str, decision: RunDecision, by: &str) -> Result<Value, Refusal> {
        match self.scheduled(|scheduler, st, s, f| scheduler.answer_run(st, s, f, request, decision, by))? {
            Some(id) => self.task(&id),
            None => Ok(Value::Null),
        }
    }
}
