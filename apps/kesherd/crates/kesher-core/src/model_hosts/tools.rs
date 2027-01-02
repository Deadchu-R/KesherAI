//! The tools of a run in kesherd: the host over the runners that a tool crate makes for one chat. The core names no
//! tool; each says itself what the permission check needs to know of a call ([`HostedTool::info`]). A call nothing says
//! anything about is not run, and a source with no runner offers no tool.

use std::sync::atomic::AtomicBool;

use crate::agent::api::{ToolCall, ToolOutput, ToolRunner, ToolSpec};
use crate::agent::execute::CallInfo;
use crate::json::Value;
use crate::session_host::drive::ToolSource;
use crate::turns::chat_run::RunTools;

/// Tools kesherd runs for a chat.
pub trait HostedTool: ToolRunner + Send {
    /// What the permission check needs to know of a call; `None` for a call these tools do not take.
    fn info(&self, call: &ToolCall) -> Option<CallInfo>;
    /// The `receipt` members for the files changed so far; `None` for none.
    fn receipt(&mut self) -> Option<Vec<(String, Value)>> {
        None
    }
}

/// The runners of one run, as one. A name two of them offer is the first one's.
pub struct HostedTools(Vec<Box<dyn HostedTool>>);

impl HostedTools {
    /// Over these runners.
    pub fn new(runners: Vec<Box<dyn HostedTool>>) -> HostedTools {
        HostedTools(runners)
    }

    fn owner(&self, name: &str) -> Option<usize> {
        self.0.iter().position(|r| r.specs().iter().any(|s| s.name == name))
    }
}

impl RunTools for HostedTools {
    fn specs(&self) -> Vec<ToolSpec> {
        let mut all: Vec<ToolSpec> = Vec::new();
        for spec in self.0.iter().flat_map(|r| r.specs()) {
            if !all.iter().any(|s| s.name == spec.name) {
                all.push(spec);
            }
        }
        all
    }

    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        self.owner(&call.name).and_then(|at| self.0[at].info(call))
    }

    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        match self.owner(&call.name) {
            Some(at) if self.0[at].info(call).is_some() => self.0[at].run(call, stop),
            _ => Err("There is no such tool.".to_string()),
        }
    }

    /// The first runner that changed files tells its receipt; the file tools that keep one are one runner.
    fn receipt(&mut self) -> Option<Vec<(String, Value)>> {
        self.0.iter_mut().find_map(|r| r.receipt())
    }

    /// Hosted changes are each answered by a person: at that moment the app checks the chat again, as kesherd runs no
    /// plugin hook of its own.
    fn asks_every_change(&self) -> bool {
        true
    }
}

/// Makes the runners of a run of this chat, in its folder.
pub type Runners = dyn Fn(&str, Option<&str>) -> Vec<Box<dyn HostedTool>> + Send + Sync;

/// [`ToolSource`] over the runners a tool crate makes.
pub struct HostedSource(Box<Runners>);

impl HostedSource {
    /// `make` is asked once for every run.
    pub fn new(make: Box<Runners>) -> HostedSource {
        HostedSource(make)
    }
}

impl ToolSource for HostedSource {
    fn tools(&self, chat: &str, folder: Option<&str>) -> Box<dyn RunTools> {
        let tools = Box::new(HostedTools::new((self.0)(chat, folder)));
        match folder {
            Some(folder) => Box::new(super::rules::WithRules::new(tools, folder)),
            None => tools,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Offers one tool and knows only calls of `known`.
    struct One(&'static str);

    impl ToolRunner for One {
        fn specs(&self) -> Vec<ToolSpec> {
            vec![ToolSpec { name: self.0.into(), description: String::new(), input_schema: Value::Null, defer_loading: None }]
        }
        fn run(&mut self, _: &ToolCall, _: &AtomicBool) -> Result<ToolOutput, String> {
            panic!("no call of this test may run")
        }
    }

    impl HostedTool for One {
        fn info(&self, call: &ToolCall) -> Option<CallInfo> {
            (call.id == "known").then(|| CallInfo { risk: "read".into(), ..CallInfo::default() })
        }
    }

    #[test]
    fn a_call_nothing_knows_is_not_run() {
        let stop = AtomicBool::new(false);
        let call = |id: &str, name: &str| ToolCall { id: id.into(), name: name.into(), arguments: Value::Obj(Vec::new()) };
        let source = HostedSource::new(Box::new(|_, _| vec![Box::new(One("a")), Box::new(One("a"))]));
        let mut tools = source.tools("chat", None);
        assert_eq!(tools.specs().len(), 1);
        assert!(tools.info(&call("other", "a")).is_none() && tools.info(&call("known", "b")).is_none());
        for refused in [call("other", "a"), call("known", "b")] {
            assert_eq!(tools.run(&refused, &stop).unwrap_err(), "There is no such tool.");
        }
        assert!(tools.info(&call("known", "a")).is_some() && tools.receipt().is_none());
        assert!(HostedSource::new(Box::new(|_, _| Vec::new())).tools("chat", None).specs().is_empty());
    }
}
