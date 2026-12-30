//! What the hosts of the unattended agents (UA-11..15) ask of the app, and the calls they make. The app does what only
//! it can: chats, pipelines, self-work, the guarded page fetch, the model keys. Nothing here serves a route or starts a
//! loop: the switch seats a link and calls the hosts. A name the link does not know is refused, so until the switch
//! adds these to a link's table (and the app answers them) nothing happens.

#![allow(dead_code)]

use std::time::Duration;

use crate::host_link::{Calls, Closed};
use crate::json::Value;
use crate::tasks::app_link::{AppLink, Unanswered};

/// The calls the routine host makes that no link table has yet. `notify`, `saveReport`, `batch.create` and
/// `batch.poll` are already in the task engine's table and answered by the app.
pub(super) const UA_CALLS: Calls = &[
    ("routine.pipeline", Closed::Fail),
    ("routine.prompt", Closed::Fail),
    ("routine.selfWork", Closed::Fail),
    ("routine.inboxRun", Closed::Fail),
    ("routine.inboxSet", Closed::Fail),
    ("routine.digest", Closed::Fail),
    ("routine.pageText", Closed::Fail),
    ("routine.state", Closed::Fail),
    ("routine.discard", Closed::Keep),
    ("routine.telegram", Closed::Keep),
];

/// The app as these hosts see it.
pub(super) trait AppCalls: Send + Sync {
    /// Whether an app exchanged lately.
    fn connected(&self) -> bool;
    /// The app's last settings copy.
    fn copy(&self) -> Option<Value>;
    /// A note to the app.
    fn tell(&self, name: &str, args: Value) -> bool;
    /// A question, waited for at most `wait`.
    fn ask(&self, name: &str, args: Value, wait: Duration) -> Result<Value, Unanswered>;
}

impl AppCalls for &'static AppLink {
    fn connected(&self) -> bool {
        AppLink::connected(self)
    }

    fn copy(&self) -> Option<Value> {
        AppLink::copy(self)
    }

    fn tell(&self, name: &str, args: Value) -> bool {
        AppLink::tell(self, name, args)
    }

    fn ask(&self, name: &str, args: Value, wait: Duration) -> Result<Value, Unanswered> {
        AppLink::ask(self, name, args, wait)
    }
}

pub(super) fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// An unanswered question in words.
pub(super) fn why(e: Unanswered) -> String {
    match e {
        Unanswered::Closed => "KesherAI is closed.".into(),
        Unanswered::TimedOut => "KesherAI did not answer in time.".into(),
        Unanswered::Refused => "KesherAI does not answer this call yet.".into(),
        Unanswered::Failed(words) => words,
    }
}

/// The fake app of the hosts' tests.
#[cfg(test)]
pub(super) mod fake {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    use super::*;

    #[derive(Default)]
    pub(crate) struct State {
        pub(crate) closed: bool,
        pub(crate) copy: Option<Value>,
        pub(crate) told: Vec<(String, Value)>,
        pub(crate) asked: Vec<(String, Value)>,
        /// The answer of each name; a name that is not here is refused.
        pub(crate) answers: HashMap<&'static str, Result<Value, Unanswered>>,
    }

    #[derive(Clone, Default)]
    pub(crate) struct FakeApp(pub(crate) Arc<Mutex<State>>);

    impl FakeApp {
        pub(crate) fn answer(&self, name: &'static str, json: &str) {
            self.0.lock().unwrap().answers.insert(name, Ok(Value::parse(json).unwrap()));
        }

        pub(crate) fn asked(&self) -> Vec<String> {
            self.0.lock().unwrap().asked.iter().map(|a| a.0.clone()).collect()
        }

        pub(crate) fn told(&self) -> Vec<(String, Value)> {
            self.0.lock().unwrap().told.clone()
        }
    }

    impl AppCalls for FakeApp {
        fn connected(&self) -> bool {
            !self.0.lock().unwrap().closed
        }

        fn copy(&self) -> Option<Value> {
            self.0.lock().unwrap().copy.clone()
        }

        fn tell(&self, name: &str, args: Value) -> bool {
            self.0.lock().unwrap().told.push((name.into(), args));
            true
        }

        fn ask(&self, name: &str, args: Value, _wait: Duration) -> Result<Value, Unanswered> {
            let mut state = self.0.lock().unwrap();
            state.asked.push((name.into(), args));
            state.answers.get(name).cloned().unwrap_or(Err(Unanswered::Refused))
        }
    }
}

/// No routes: the hosts serve none.
pub(super) static ROUTES: &[super::Route] = &[];
