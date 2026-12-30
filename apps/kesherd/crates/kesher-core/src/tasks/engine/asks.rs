//! The engine's Run and message asks and the notes of the Antigravity slot, as `makeAsk`, `askNote`,
//! `noteClosedAsks`, `askMessage`, `answerMessage` and `slotFreed` of packages/core/src/inbox-runner.ts: change them together. The scheduler decides; this file tells.

use super::claim::Claimed;
use super::runs::object;
use super::{locked, word, TaskEngine};
use crate::tasks::claude_run::head;
use crate::json::Value;
use crate::tasks::api::FreedNote;
use crate::tasks::gate::{RunDecision, APPROVAL_MS};
use crate::tasks::schedule::{executor_name, Action, How, Settings};
use crate::tasks::state::{Day, Refusal, State};

/// A chat agent's open ask to send one message to Antigravity. Not saved: a restart drops it.
pub(super) struct MessageAsk {
    /// The id the app chose.
    request: String,
    /// When it lapses, ms.
    until: f64,
    /// What `openAsks` shows of it.
    card: Value,
}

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

    /// A yes counts against the same daily limit as a run; nothing is asked when that is reached (`askMessage`).
    pub(super) fn ask_message(&self, info: &Value, request: &str) -> Result<Value, Refusal> {
        if request.is_empty() {
            return Err(Refusal::new(400, "A message ask needs its requestId."));
        }
        let now = self.host.now();
        let cap = Settings::from_value(&self.host.settings()).daily_cap;
        let (quota, used) = self.change(|st| {
            let quota = st.member("quota").and_then(|q| q.get("until")).and_then(Value::as_f64).filter(|until| *until > now);
            Ok((quota, st.used(Day::Today, now)))
        })?;
        if let Some(until) = quota {
            return Err(Refusal::new(429, &format!("Antigravity's quota ran out; it can run again at {}.", kesher_base::date::iso(until.max(0.0)))));
        }
        if used >= cap {
            return Err(Refusal::new(429, &format!("Today's limit of {cap} Antigravity runs is reached (Settings > Task inbox).")));
        }
        let until = now + self.host.approval_ms().unwrap_or(APPROVAL_MS) as f64;
        let left = (cap - used).max(0.0);
        {
            let mut asks = locked(&self.messages);
            asks.retain(|a| a.request != request);
            let ask = object(vec![("requestId", Value::text(request)), ("at", Value::number(now)), ("until", Value::number(until)), ("left", Value::number(left))]);
            let shown = object(vec![("title", Value::text(word(info, "title"))), ("text", Value::text(word(info, "text"))), ("where", Value::text(word(info, "where"))), ("ask", ask)]);
            asks.push(MessageAsk { request: request.to_string(), until, card: shown });
        }
        let title = head(word(info, "title"), 200);
        let said = if self.host.hebrew() { format!("נשארו {left} להיום") } else { format!("{left} left today") };
        let card = vec![("requestId", Value::text(request)), ("question", Value::text(title)), ("until", Value::number(until))];
        self.host.note(&object(vec![
            ("notify", Value::text(self.en_unless_hebrew("✦ להריץ את זה ב-Antigravity?", "✦ Run this in Antigravity?"))),
            ("body", Value::Str(format!("{} · {said}", head(title, 120)))),
            ("ask", object(card)),
        ]));
        Ok(object(vec![("requestId", Value::text(request)), ("left", Value::number(left))]))
    }

    /// Ends an open message ask and tells the app `answer`; false when it was not open.
    pub(super) fn end_message(&self, request: &str, answer: &str) -> bool {
        {
            let mut asks = locked(&self.messages);
            let before = asks.len();
            asks.retain(|a| a.request != request);
            if asks.len() == before {
                return false;
            }
        }
        self.host.asks_closed(&[request.to_string()]);
        self.host.message_answered(request, answer);
        true
    }

    /// The owner's answer; `by` is who was verified to give it. `false`: no such ask is open (`answerMessage`).
    pub(super) fn answer_message(&self, request: &str, allow: bool, by: &str) -> Result<bool, Refusal> {
        let Some(until) = locked(&self.messages).iter().find(|a| a.request == request).map(|a| a.until) else { return Ok(false) };
        if by.is_empty() {
            return Ok(false);
        }
        let now = self.host.now();
        if until <= now {
            self.end_message(request, "timeout");
            return Ok(false);
        }
        // The limit may have been reached since it was asked.
        let cap = Settings::from_value(&self.host.settings()).daily_cap;
        let yes = allow && self.change(|st| Ok(st.count_message(cap, now)))?;
        self.end_message(request, if yes { "allow" } else { "deny" });
        Ok(true)
    }

    /// Ends the message asks whose time is over.
    pub(super) fn expire_messages(&self) {
        let now = self.host.now();
        let over: Vec<String> = locked(&self.messages).iter().filter(|a| a.until <= now).map(|a| a.request.clone()).collect();
        for request in over {
            self.end_message(&request, "timeout");
        }
    }

    /// The open message asks, as `openAsks` shows them.
    pub(super) fn message_cards(&self) -> Vec<Value> {
        locked(&self.messages).iter().map(|a| a.card.clone()).collect()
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

    /// "Move it?" for a hand-picked task whose executor is out of quota.
    fn tell_move_ask(&self, id: &str, from: &str, to: &str) -> Result<(), Refusal> {
        let task = self.task(id)?;
        let title = word(&task, "title");
        let (from, to) = (executor_name(from), executor_name(to));
        let head = if self.host.english() { format!("↪ {from} is out of quota") } else { format!("↪ המכסה של {from} נגמרה") };
        let body = if self.host.english() { format!("{id}: {title} · move it to {to}?") } else { format!("{id}: {title} · להעביר אל {to}?") };
        self.host.note(&object(vec![
            ("notify", Value::Str(head)),
            ("body", Value::Str(body)),
            ("path", Value::Str(format!("#/task-inbox/{id}"))),
            ("phone", Value::Bool(true)),
            ("category", Value::text("quotas")),
        ]));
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
        let mut failed = Ok(());
        let noted = locked(&self.scheduler).take_noted();
        self.log_noted(noted);
        for action in actions {
            match action {
                Action::Start { id, run_by, quiet } => {
                    // Held until the start is over, so the claim is not closed meanwhile.
                    let _starting = match run_by.as_str() {
                        "codex" | "antigravity" | "claude" => match self.claim_start(&id) {
                            Ok(Claimed::Go(starting)) => starting,
                            refused => {
                                let why = match &refused {
                                    Err(e) => e.error.as_str(),
                                    _ => "the claim could not be written",
                                };
                                self.not_started(&id, why)?;
                                if let Ok(Claimed::Taken(note)) = refused {
                                    self.taken(&id, &note)?;
                                } else {
                                    failed = failed.and(refused.map(drop));
                                }
                                continue;
                            }
                        },
                        _ => None,
                    };
                    let started = match run_by.as_str() {
                        "codex" => self.start_codex(&id),
                        "antigravity" => self.start_agy(&id, quiet),
                        "claude" => self.start_claude(&id),
                        _ => self.not_started(&id, "kesherd does not run this agent yet"),
                    };
                    // A start that failed gives its claim back, and the other starts still happen.
                    if let Err(e) = started {
                        locked(&self.stops).remove(&id);
                        locked(&self.controls).remove(&id);
                        if let Err(again) = self.not_started(&id, &e.error) {
                            eprintln!("[tasks] {id}: the claim was not given back: {}", again.error);
                        }
                        failed = failed.and(Err(e));
                    }
                }
                Action::Ask { id, quiet: false } => self.tell_ask(&id, false)?,
                Action::Freed { note, ended, .. } => self.tell_freed(&note, &ended)?,
                Action::Stop { id } => self.stop_for_window(&id)?,
                Action::HandToLocal { id } => self.hand_to_local(&id)?,
                Action::Failover => self.quota_failover()?,
                Action::AskMove { id, from, to } => self.tell_move_ask(&id, &from, &to)?,
                _ => {}
            }
        }
        failed
    }

    /// Runs one step of the scheduler on the file, then what it left.
    pub(super) fn scheduled<R>(&self, f: impl FnOnce(&mut crate::tasks::schedule::Scheduler, &mut State, &Settings, &crate::tasks::schedule::Facts) -> Result<R, Refusal>) -> Result<R, Refusal> {
        let settings = Settings::from_value(&self.host.settings());
        let facts = self.facts();
        let (out, actions) = {
            let mut scheduler = locked(&self.scheduler);
            // A refusal is an answer: what the press already changed is saved.
            let out = self.change(|st| Ok(f(&mut scheduler, st, &settings, &facts)));
            scheduler.take_shown().iter().for_each(|t| self.host.changed(t));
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
