//! What the hosts of UA-16..24 ([`super::lead`], [`super::morning`], [`super::lead_desk`], [`super::outside`],
//! [`super::resume`]) ask of the app, and what they share. Besides [`LEAD_CALLS`] they use `notify`, `forClaude` and
//! `draining`, which the app already answers. Every text on its way to a model passes the lead channel's key check.
//! Nothing here logs a text, a key or an argument.

#![allow(dead_code)]

use std::path::Path;
use std::time::Duration;

use crate::host_link::{Calls, Closed};
use crate::json::Value;

use super::app_calls::{object, AppCalls};

/// The calls no link table has yet: until the switch adds them and the app answers them, they are refused.
pub(crate) const LEAD_CALLS: Calls = &[
    // The lead: its last life sign (the app gets the lead's calls), and a headless Claude Code run with the app's checks.
    ("lead.lastSeen", Closed::Fail),
    ("lead.wake", Closed::Fail),
    // The lead chat: the task chat's desk, the context inputs, the Claude usage and the small model stay the app's.
    ("lead.task", Closed::Fail),
    ("lead.propose", Closed::Fail),
    ("lead.gather", Closed::Fail),
    ("lead.quota", Closed::Fail),
    ("lead.hasModel", Closed::Fail),
    ("lead.complete", Closed::Fail),
    // Outside runs and activity: the phone, the owner's opt-ins and the sealed send to the hub stay the app's.
    ("agents.phone", Closed::Drop),
    ("agents.optIns", Closed::Fail),
    ("agents.activity", Closed::Drop),
    // The resume card's areas live in the app.
    ("resume.chat", Closed::Fail),
    ("resume.helper", Closed::Fail),
    ("resume.inbox", Closed::Fail),
    ("resume.selfWork", Closed::Fail),
    ("resume.engine", Closed::Fail),
];

/// A short question.
pub(crate) const SOON: Duration = Duration::from_secs(30);

/// One task inbox setting of the app's last copy.
pub(crate) fn setting(app: &dyn AppCalls, key: &str) -> Option<Value> {
    app.copy()?.get("settings")?.get(key).cloned()
}

/// The owner reads English (`lang` of the copy); Hebrew otherwise.
pub(crate) fn english(app: &dyn AppCalls) -> bool {
    app.copy().is_some_and(|c| c.get("lang").and_then(Value::as_str) == Some("en"))
}

/// The task inbox's project folder.
pub(crate) fn project(app: &dyn AppCalls) -> Option<String> {
    setting(app, "repo").and_then(|r| r.as_str().map(str::to_string)).filter(|r| !r.is_empty())
}

/// Whether the project has a file.
pub(crate) fn project_has(app: &dyn AppCalls, path: &str) -> bool {
    project(app).is_some_and(|dir| Path::new(&dir).join(path).exists())
}

/// Whether a text may go to a model: no key or token found. A check that could not run counts as a find.
pub(crate) fn safe_for_model(text: &str) -> bool {
    crate::leak_guard::find_leaks(text, &crate::leak_guard::Context::default()).is_ok_and(|hits| hits.is_empty())
}

/// A phone and computer note that opens `path`.
pub(crate) fn notify(app: &dyn AppCalls, title: &str, body: &str, path: &str) {
    let opts = object(vec![("path", Value::text(path)), ("phone", Value::Bool(true))]);
    app.tell("notify", object(vec![("title", Value::text(title)), ("body", Value::text(body)), ("opts", opts)]));
}

/// A line in the lead channel (the app keeps the channel's file). `false`: not passed on.
pub(crate) fn post(app: &dyn AppCalls, kind: &str, text: &str) -> bool {
    safe_for_model(text) && app.tell("forClaude", object(vec![("kind", Value::text(kind)), ("text", Value::text(text))]))
}
