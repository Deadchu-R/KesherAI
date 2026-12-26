//! What only the app knows about an ask, told with the command ([`Gate`]), so no rule waits for the app while it holds a
//! chat. What the app must save (`config.json` is its file) is collected in `keep`.

use std::time::{SystemTime, UNIX_EPOCH};

use aws_lc_rs::rand::{SecureRandom, SystemRandom};

use crate::agent::api::Event;
use crate::json::Value;
use crate::port::{EditRefused, Gate};

/// The `facts` of an `approval` command, and what its answer tells the app to keep.
#[derive(Debug, Default)]
pub(super) struct Facts {
    number_match: bool,
    high_risk: bool,
    phone_blocked: bool,
    /// The app's policy on an edited call.
    pub(super) edit: Option<Result<(), EditRefused>>,
    /// Grants and rules for the app to save.
    pub(super) keep: Vec<Value>,
}

impl Facts {
    /// Reads `facts`; what is absent is off.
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
        Facts { number_match: flag("numberMatch"), high_risk: flag("highRisk"), phone_blocked: flag("phoneBlocked"), edit, keep: Vec::new() }
    }

    fn keep_as(&mut self, kind: &str, value: Value) {
        self.keep.push(Value::Obj(vec![(kind.to_string(), value)]));
    }
}

impl Gate for Facts {
    fn number_match_on(&self) -> bool {
        self.number_match
    }
    fn high_risk(&self, _ask: &Event) -> bool {
        self.high_risk
    }
    fn phone_blocked(&self, _ask: &Event, _local: bool, _decision: &str) -> bool {
        self.phone_blocked
    }
    fn keep_grant(&mut self, choice: &str, ask: &Event, _chat: &str, command: Option<&str>) -> Result<(), String> {
        let mut grant = vec![("choice".to_string(), Value::text(choice)), ("tool".to_string(), ask.get("name").cloned().unwrap_or(Value::Null))];
        grant.extend(command.map(|c| ("command".to_string(), Value::text(c))));
        self.keep_as("grant", Value::Obj(grant));
        Ok(())
    }
    fn keep_rule(&mut self, rule: Value) -> Result<(), String> {
        self.keep_as("rule", rule);
        Ok(())
    }
    fn iso(&self, ms: u64) -> String {
        crate::games::unreal_bridge::iso(ms as f64)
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
