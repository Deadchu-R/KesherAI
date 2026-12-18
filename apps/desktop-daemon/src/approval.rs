//! Server-side approval gate (same rules as `ApprovalGate` in desktop-bridge.ts). The daemon asks it before it runs
//! any action, so a phone that skips the approval dialog still cannot make the daemon type, press keys or start apps.

use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    Click { node_id: String },
    Scroll { node_id: String, dy: i32 },
    Type { node_id: String, text: String },
    Key { key: String },
    Launch { app: String },
}

impl Action {
    /// Writing, key presses and starting apps wait for the user; clicks and scrolls run at once.
    pub fn needs_approval(&self) -> bool {
        matches!(self, Action::Type { .. } | Action::Key { .. } | Action::Launch { .. })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Interrupt {
    pub id: String,
    pub action: Action,
    pub expires_at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Proposal {
    Run,
    Interrupt(Interrupt),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    Waiting,
    Approved,
    Denied,
}

#[derive(Debug)]
pub struct ApprovalGate {
    ttl_ms: u64,
    next: u64,
    pending: HashMap<String, (Action, u64, State)>,
}

impl ApprovalGate {
    pub fn new(ttl_ms: u64) -> Self {
        ApprovalGate { ttl_ms, next: 0, pending: HashMap::new() }
    }

    pub fn propose(&mut self, action: Action, now: u64) -> Proposal {
        if !action.needs_approval() {
            return Proposal::Run;
        }
        self.sweep(now);
        self.next += 1;
        let id = format!("apr-{}", self.next);
        let expires_at = now + self.ttl_ms;
        self.pending.insert(id.clone(), (action.clone(), expires_at, State::Waiting));
        Proposal::Interrupt(Interrupt { id, action, expires_at })
    }

    /// Records the user's answer once; false if unknown, expired or already answered.
    pub fn resolve(&mut self, id: &str, approve: bool, now: u64) -> bool {
        match self.pending.get_mut(id) {
            Some((_, exp, state)) if *state == State::Waiting && now < *exp => {
                *state = if approve { State::Approved } else { State::Denied };
                true
            }
            _ => false,
        }
    }

    /// Takes an approved action to run it, once.
    pub fn take(&mut self, id: &str, now: u64) -> Option<Action> {
        let ready = matches!(self.pending.get(id), Some((_, exp, State::Approved)) if now < *exp);
        if ready {
            self.pending.remove(id).map(|(a, _, _)| a)
        } else {
            None
        }
    }

    pub fn waiting(&mut self, now: u64) -> usize {
        self.sweep(now);
        self.pending.values().filter(|(_, _, s)| *s == State::Waiting).count()
    }

    fn sweep(&mut self, now: u64) {
        self.pending.retain(|_, (_, exp, s)| now < *exp && *s != State::Denied);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn approve_once() {
        let mut g = ApprovalGate::new(1000);
        assert_eq!(g.propose(Action::Click { node_id: "b".into() }, 0), Proposal::Run);
        let Proposal::Interrupt(i) = g.propose(Action::Type { node_id: "e".into(), text: "hi".into() }, 0) else { panic!("expected interrupt") };
        assert_eq!(g.take(&i.id, 1), None);
        assert_eq!(g.waiting(1), 1);
        assert!(g.resolve(&i.id, true, 2));
        assert!(!g.resolve(&i.id, false, 3));
        assert_eq!(g.take(&i.id, 4), Some(i.action.clone()));
        assert_eq!(g.take(&i.id, 5), None);
    }

    #[test]
    fn denied_and_expired_never_run() {
        let mut g = ApprovalGate::new(1000);
        let Proposal::Interrupt(a) = g.propose(Action::Launch { app: "cmd".into() }, 0) else { panic!() };
        let Proposal::Interrupt(b) = g.propose(Action::Key { key: "Enter".into() }, 0) else { panic!() };
        assert!(g.resolve(&a.id, false, 1));
        assert_eq!(g.take(&a.id, 2), None);
        assert!(!g.resolve(&b.id, true, 1000));
        assert_eq!(g.take(&b.id, 1001), None);
    }
}
