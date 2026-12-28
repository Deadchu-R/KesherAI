//! The run guard in a user's own chats: `core/chat-run-guard.ts`, on the task chain's [`Guard`] (the hard rules of
//! `agent-watch.ts`). Library only: nothing calls it. The host gives the chat's events and calls [`ChatWatch::tick`]
//! every [`CHAT_GUARD_EVERY_MS`].
//!
//! A chat is told once per turn that it looks stuck; it is stopped only while "stop what is stuck" applies, and only for
//! no progress. The other limits are only told, and the guard watches on after them.

use crate::json::Value;
use crate::tasks::watch::{limits_for, Guard, StopReason, Stopped};

/// How often the chat guard looks at the clock during a turn (ms).
pub const CHAT_GUARD_EVERY_MS: u64 = 30_000;

/// The chat events that count as progress by themselves (a tool call counts when it is not a repeat).
pub const PROGRESS_EVENTS: [&str; 11] = ["user", "assistant", "receipt", "approval_request", "approval_result", "question", "answer", "tool_progress", "undo", "plan", "todo"];

/// `chatGuardOn`: the setting (on unless false), and not a persona or group chat or an unattended run.
pub fn chat_guard_on(setting: Option<bool>, unattended: bool, persona: Option<&str>, group_members: usize) -> bool {
    setting != Some(false) && !unattended && persona.is_none_or(str::is_empty) && group_members == 0
}

/// `stuckChatNote`: the grey note of an automatic stop.
pub fn stuck_chat_note(minutes: f64) -> String {
    let m = Value::number(minutes).write();
    format!("Stopped: no progress for {m} min. \"Continue what was running\" brings it back. / נעצר: אין התקדמות במשך {m} דק׳. \"המשך את מה שרץ\" מחזיר אותו.")
}

/// What the host knows about the chat now.
pub trait Chat {
    /// Whether to watch the turn that starts now ([`chat_guard_on`]).
    fn on(&self) -> bool;
    /// `maxMinutes`, `stallMinutes` and `maxRequests` of the settings.
    fn limits(&self) -> (Option<f64>, Option<f64>, Option<f64>);
    /// Minutes without progress after which a turn is stopped by itself; `None` while that does not apply.
    fn auto_stop(&self) -> Option<f64>;
    /// The turn legitimately waits for a model load, an engine job or a running game.
    fn hold(&self) -> bool;
    /// When the person last used this chat (ms).
    fn touched(&self) -> f64;
}

/// What the host is to do.
#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    /// Show the "may be stuck" line to the user (not to the model).
    Advise(StopReason),
    /// Add the note, use the chat's own Stop, and record that `minutes` ran out.
    Stop { note: String, minutes: f64 },
}

struct Turn {
    guard: Guard,
    /// The minutes of an automatic stop; `None`: advise only.
    stop_after: Option<f64>,
    /// Whether this chat is told ([`Chat::on`] when the turn started).
    advise: bool,
    advised: bool,
}

/// Watches every turn of one chat.
#[derive(Default)]
pub struct ChatWatch {
    turn: Option<Turn>,
    seen: u64,
    waiting: bool,
}

impl ChatWatch {
    /// One event of the chat's session.
    pub fn event(&mut self, event: &Value, chat: &dyn Chat, now: f64) -> Option<Action> {
        let kind = event.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "run_guard" {
            return None;
        }
        if kind == "status" {
            let status = event.get("status").and_then(Value::as_str).unwrap_or("");
            if status == "running" || status == "waiting" {
                if self.turn.is_none() && status == "running" && (chat.on() || chat.auto_stop().is_some()) {
                    self.start(chat, now);
                }
                self.waiting = status == "waiting";
            } else {
                self.turn = None;
            }
        }
        let turn = self.turn.as_mut()?;
        if PROGRESS_EVENTS.contains(&kind) {
            self.seen += 1;
        }
        if kind != "tool_call" {
            return None;
        }
        // The step goes to the guard as data under a name that is no shell's: a chat's commands have their own approval
        // gate, and this guard never judges them.
        let member = |key: &str| event.get(key).cloned().unwrap_or(Value::Null);
        let step = Value::Obj(vec![("tool".to_string(), member("name")), ("args".to_string(), member("input"))]);
        let stopped = turn.guard.step("step", &step, now);
        action(turn, stopped, now)
    }

    /// One look at the clock.
    pub fn tick(&mut self, chat: &dyn Chat, now: f64) -> Option<Action> {
        let turn = self.turn.as_mut()?;
        let (waiting, seen) = (self.waiting, self.seen);
        let mut fingerprint = || if waiting { format!("w{now}") } else { format!("{seen}:{}", chat.touched()) };
        let stopped = turn.guard.tick(now, chat.hold(), &mut fingerprint);
        action(turn, stopped, now)
    }

    fn start(&mut self, chat: &dyn Chat, now: f64) {
        self.seen = 0;
        self.waiting = false;
        let stop_after = chat.auto_stop().filter(|m| *m != 0.0 && !m.is_nan());
        let (max_minutes, stall_minutes, max_requests) = chat.limits();
        let limits = limits_for(0.0, max_minutes, stop_after.or(stall_minutes), max_requests);
        self.turn = Some(Turn { guard: Guard::new(limits, "", false, now), stop_after, advise: chat.on(), advised: false });
    }
}

fn action(turn: &mut Turn, stopped: Option<Stopped>, now: f64) -> Option<Action> {
    let reason = stopped?.reason;
    if let Some(minutes) = turn.stop_after.filter(|_| reason == StopReason::Stall) {
        return Some(Action::Stop { note: stuck_chat_note(minutes), minutes });
    }
    turn.guard.carry_on(reason);
    if !turn.advise || turn.advised {
        return None;
    }
    turn.advised = true;
    turn.guard.rescue(now);
    Some(Action::Advise(reason))
}
