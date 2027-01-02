//! Passes of hosted chats: a change, a command or a web request that the chat's mode (or a saved rule) allows without a
//! card still runs only after whoever can run the checks kesherd cannot says so for this one call. A caller of the
//! chat routes offers to answer passes for a chat; without that offer, or without a yes in time, the card stays.

use std::collections::HashMap;
use std::sync::{Condvar, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

/// How long a call waits for its pass before it gets a card instead.
const LIMIT: Duration = Duration::from_secs(10);
/// How often Stop is looked at while waiting.
const LOOK: Duration = Duration::from_millis(50);

#[derive(Default)]
struct Passes {
    /// For each chat that offered: the passes open now, with their answers.
    chats: HashMap<String, HashMap<String, Option<bool>>>,
}

fn passes() -> (MutexGuard<'static, Passes>, &'static Condvar) {
    static PASSES: OnceLock<(Mutex<Passes>, Condvar)> = OnceLock::new();
    let (all, changed) = PASSES.get_or_init(Default::default);
    (all.lock().unwrap_or_else(PoisonError::into_inner), changed)
}

/// Whether the caller of this chat answers passes from now on.
pub fn offer(chat: &str, answers: bool) {
    let (mut all, changed) = passes();
    if answers {
        all.chats.entry(chat.to_string()).or_default();
    } else {
        all.chats.remove(chat);
    }
    changed.notify_all();
}

/// Opens the pass `id` and waits for its answer: `true` only for a yes given while it waited.
pub fn wait(chat: &str, id: String, stopped: &dyn Fn() -> bool) -> bool {
    let (mut all, changed) = passes();
    let Some(open) = all.chats.get_mut(chat) else { return false };
    open.insert(id.clone(), None);
    let end = Instant::now() + LIMIT;
    loop {
        let answer = all.chats.get(chat).and_then(|open| open.get(&id).copied());
        let late = Instant::now() >= end || stopped();
        match answer {
            Some(None) if !late => all = changed.wait_timeout(all, LOOK).unwrap_or_else(PoisonError::into_inner).0,
            answer => {
                if let Some(open) = all.chats.get_mut(chat) {
                    open.remove(&id);
                }
                return !stopped() && answer == Some(Some(true));
            }
        }
    }
}

/// The passes of a chat that wait for an answer.
pub fn pending(chat: &str) -> Vec<String> {
    let (all, _) = passes();
    all.chats.get(chat).map(|open| open.iter().filter(|(_, answer)| answer.is_none()).map(|(id, _)| id.clone()).collect()).unwrap_or_default()
}

/// Answers an open pass; `false` when none of that id waits.
pub fn answer(chat: &str, id: &str, yes: bool) -> bool {
    let (mut all, changed) = passes();
    let Some(slot) = all.chats.get_mut(chat).and_then(|open| open.get_mut(id)).filter(|slot| slot.is_none()) else { return false };
    *slot = Some(yes);
    changed.notify_all();
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_yes_to_an_open_pass_counts() {
        assert!(!wait("pass-none", "p1".into(), &|| false), "nobody offered");
        offer("pass-a", true);
        assert!(!answer("pass-a", "p1", true), "no pass is open yet");
        for said in [true, false] {
            let waiting = std::thread::spawn(|| wait("pass-a", "p1".into(), &|| false));
            while pending("pass-a").is_empty() {
                std::thread::sleep(Duration::from_millis(5));
            }
            assert!(!answer("pass-a", "other", true));
            assert!(answer("pass-a", "p1", said));
            assert_eq!(waiting.join().unwrap(), said);
        }
        assert!(!wait("pass-a", "p2".into(), &|| true), "a stopped run gets no pass");
        assert!(pending("pass-a").is_empty());
        offer("pass-a", false);
    }
}
