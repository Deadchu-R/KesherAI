//! What only the app knows about an ask, told with the command ([`Gate`]), so no rule waits for the app while it holds a
//! chat. What the app must save (`config.json` is its file) is collected in `keep`.
//!
//! The rules for an answer from another device do not wait for the app: the card's risk is judged here
//! (`classifyApproval`, `askRisk`), and both settings (`blockHighRiskPhone`, `numberMatchAsk`) count as on unless the
//! command says `false`. So a command with no `facts` refuses a high-risk yes from another device. What the app says
//! can only add to the card's risk.

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use aws_lc_rs::rand::{SecureRandom, SystemRandom};

use crate::agent::api::Event;
use crate::approval_grants::{grant_for, high_risk_ask, phone_approve_blocked, with_always, with_grant, Request, SavedRules};
use crate::json::{Value, Wire};
use crate::port::{EditRefused, Gate};

/// The `facts` of an `approval` command, and what its answer tells the app to keep.
#[derive(Default)]
pub(super) struct Facts {
    /// `numberMatchAsk` is off (`numberMatch: false`).
    no_number_match: bool,
    /// `blockHighRiskPhone` is off (`blockHighRiskPhone: false`).
    no_phone_block: bool,
    high_risk: bool,
    phone_blocked: bool,
    /// The app's policy on an edited call.
    pub(super) edit: Option<Result<(), EditRefused>>,
    /// Grants and rules for the app to save.
    pub(super) keep: Vec<Value>,
    /// Set when kesherd saves the rules itself, before the card is answered.
    pub(super) saver: Option<Arc<dyn SavedRules>>,
}

impl Facts {
    /// Reads `facts`. An absent setting counts as on.
    pub(super) fn read(facts: Option<&Value>) -> Facts {
        let flag = |key: &str| facts.and_then(|f| f.get(key)) == Some(&Value::Bool(true));
        let edit = facts.and_then(|f| f.get("edit")).map(|edit| {
            let error = edit.get("error").and_then(Value::as_str).unwrap_or_default().to_string();
            match edit.get("refused").and_then(Value::as_str) {
                None if edit.get("ok") == Some(&Value::Bool(true)) => Ok(()),
                Some("gone") => Err(EditRefused::Gone(error)),
                Some("blocked") => Err(EditRefused::Blocked(error)),
                _ => Err(EditRefused::Invalid(error)),
            }
        });
        let off = |key: &str| facts.and_then(|f| f.get(key)) == Some(&Value::Bool(false));
        Facts { no_number_match: off("numberMatch"), no_phone_block: off("blockHighRiskPhone"), high_risk: flag("highRisk"), phone_blocked: flag("phoneBlocked"), edit, keep: Vec::new(), saver: None }
    }

    fn keep_as(&mut self, kind: &str, value: Value) {
        self.keep.push(Value::Obj(vec![(kind.to_string(), value)]));
    }
}

impl Gate for Facts {
    fn number_match_on(&self) -> bool {
        !self.no_number_match
    }
    fn high_risk(&self, ask: &Event) -> bool {
        self.high_risk || high_risk_ask(&ask.to_value())
    }
    fn phone_blocked(&self, ask: &Event, local: bool, decision: &str) -> bool {
        // The app's own refusal, then kesherd's, on the same test as `phoneBlockedAsk`.
        !local && decision != "deny" && (self.phone_blocked || phone_approve_blocked(&ask.to_value(), !self.no_phone_block, local, decision, self.high_risk(ask)))
    }
    fn keep_grant(&mut self, choice: &str, ask: &Event, chat: &str, command: Option<&str>) -> Result<(), String> {
        let mut grant = vec![("choice".to_string(), Value::text(choice)), ("tool".to_string(), ask.get("name").cloned().unwrap_or(Value::Null))];
        grant.extend(command.map(|c| ("command".to_string(), Value::text(c))));
        // The rule itself, for who has no `grantFor`: none for a choice or a step that keeps nothing.
        let asked = ask.to_value();
        let now = self.now();
        let rule = grant_for(&Request::read(&asked), choice, chat, now, command);
        if let (Some(saver), Some(rule)) = (&self.saver, &rule) {
            saver.change(&|rules| with_grant(rules, rule, now))?;
        }
        grant.extend(rule.map(|rule| ("rule".to_string(), rule)));
        self.keep_as("grant", Value::Obj(grant));
        Ok(())
    }
    fn keep_rule(&mut self, rule: Value) -> Result<(), String> {
        if let Some(saver) = &self.saver {
            let now = self.now();
            saver.change(&|rules| with_always(rules, &rule, now))?;
        }
        self.keep_as("rule", rule);
        Ok(())
    }
    fn iso(&self, ms: u64) -> String {
        crate::date::iso(ms as f64)
    }
    fn now(&self) -> u64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
    }
    fn random(&mut self, n: u32) -> u32 {
        random_u32() % n.max(1)
    }
}

/// From the system's secure source.
pub(super) fn random_u32() -> u32 {
    let mut bytes = [0; 4];
    // A code that could be guessed would be worse than a stop; this source does not fail on a working system.
    SystemRandom::new().fill(&mut bytes).expect("the system's random source");
    u32::from_le_bytes(bytes)
}
