//! The pause in which the user does a step themselves: the question, what the model reads back, and when the card may
//! continue by itself (`takeoverQuestion`, `takeoverResult` and `watchMovedOn` of `takeover.ts`).

use crate::page_address::Address;
use crate::takeover;

/// What the model is told when the person took the mouse or keyboard (`human-yield.ts`).
pub const HUMAN_YIELD_REASON: &str = "The user started using the mouse or keyboard, so the agent stopped and waits for them to finish.";

/// Why the agent waits for the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /// A step the rules leave to the user.
    Step(takeover::Kind),
    /// The person is using the mouse or keyboard.
    Human,
}

impl Why {
    /// The TypeScript's word.
    pub fn as_str(self) -> &'static str {
        match self {
            Why::Step(kind) => kind.as_str(),
            Why::Human => "human",
        }
    }
}

/// The card's question. `monitor` counts from 1, with more than one monitor only.
pub fn question(why: Why, place: &str, monitor: Option<u32>) -> String {
    let on = monitor.filter(|m| *m != 0).map_or_else(String::new, |m| format!(" (on monitor {m})"));
    let what = match why {
        Why::Step(takeover::Kind::Login) => "sign in",
        Why::Step(takeover::Kind::Payment) => "do the payment step",
        Why::Human => "finish what you are doing",
        Why::Step(takeover::Kind::Submit) => "press the final button",
    };
    format!("Waiting for you to take over on {place}{on}: {what} yourself, then press Continue.")
}

/// What the model gets back after the pause; its command never ran. `answer` is none when nobody can be asked.
pub fn result(why: Why, reason: &str, desktop: bool, answer: Option<&str>) -> String {
    let work = if desktop { "computer" } else { "browser" };
    let head = format!("TAKE-OVER: {reason} Your command did not run and nothing was typed or clicked.");
    let again = if desktop { "screen again (computer_screenshot)" } else { "page again (browser_snapshot or browser_read)" };
    let Some(answer) = answer else {
        return format!("{head} Stop the {work} work here: tell the user which step is waiting for them and ask them to tell you when it is done.");
    };
    let human = why == Why::Human;
    if human && answer.starts_with("continue") {
        format!("{head} The user is done with the mouse and keyboard and gives the computer back: take a new screenshot (computer_screenshot), since the screen may have changed, and go on from what it shows (do this step again if it is still needed).")
    } else if human && answer != "(timed out)" {
        format!("{head} The user keeps the computer: stop the computer work, tell the user where you stopped, and ask them to tell you when to go on.")
    } else if answer == "continue:auto" {
        let what = if desktop { "window" } else { "page" };
        format!("{head} The {what} moved on by itself (the user did the step): read the {again} and go on from what it shows. Do not repeat this step.")
    } else if answer.starts_with("continue") {
        format!("{head} The user took over and says they are done: read the {again} and go on from what it shows. Do not repeat this step.")
    } else if answer == "(timed out)" {
        format!("{head} The user did not take over within 10 minutes. Stop the {work} work, tell the user where you stopped, and ask them to tell you when they have done this step.")
    } else {
        format!("{head} The user chose not to do this step now: do not try it again. Go on with what works without it, or tell the user what you could not do.")
    }
}

/// Host and path (a query or fragment changing is not the page moving on), or the text itself.
fn page_key(at: &str) -> String {
    Address::read(at).map_or_else(|| at.to_string(), |a| format!("{}{}", a.host, a.path))
}

/// Auto-continue: the host reads where the user is every few seconds while the card waits and hands it to [`Watch::step`].
#[derive(Debug, Clone)]
pub struct Watch {
    start: String,
    own: String,
    desktop: bool,
    /// Whether the step's button should be read too: a final button often leaves the address or title as it was.
    pub wants_button: bool,
    seen: bool,
    missing: u32,
}

impl Watch {
    /// A watch from the page address or window title `from`. `own` is this computer's name.
    pub fn new(from: &str, own: &str, desktop: bool, wants_button: bool) -> Watch {
        Watch { start: page_key(from), own: own.to_string(), desktop, wants_button, seen: false, missing: 0 }
    }

    fn sensitive(&self, now: &str) -> bool {
        if self.desktop {
            takeover::is_sensitive_title(Some(now)) || takeover::is_final_title(Some(now))
        } else {
            takeover::classify(&takeover::Step { tool: "browser_click", url: Some(now), target: None }, &self.own).is_some()
        }
    }

    /// One reading: where the user is, and whether the button is still shown (`None` when unknown). `true`: continue.
    pub fn step(&mut self, now: Option<&str>, button: Option<bool>) -> bool {
        let now = now.filter(|n| !n.is_empty());
        if now.is_some_and(|n| page_key(n) != self.start && !self.sensitive(n)) {
            return true;
        }
        if !self.wants_button {
            return false;
        }
        if button == Some(true) {
            self.seen = true;
        }
        // Two readings in a row: one may fall between two drawings of the page.
        self.missing = if button == Some(false) && self.seen { self.missing + 1 } else { 0 };
        self.missing >= 2 && !now.is_some_and(|n| self.sensitive(n))
    }
}
