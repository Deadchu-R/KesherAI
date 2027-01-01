//! Several [`ToolRunner`]s as one: each call goes to the runner that offers the tool. What no runner offers is still
//! the app's. A library only: nothing calls it, and it adds no approval gate (the caller's).

use std::fmt;
use std::sync::atomic::AtomicBool;

use kesher_core::agent::api::{ToolCall, ToolOutput, ToolRunner, ToolSpec};

/// The runners of one turn; the first to offer a name runs it.
#[derive(Default)]
pub struct ToolSet<'a> {
    runners: Vec<Box<dyn ToolRunner + 'a>>,
}

impl fmt::Debug for ToolSet<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_list().entries(self.specs().iter().map(|s| &s.name)).finish()
    }
}

impl<'a> ToolSet<'a> {
    #[must_use]
    pub fn with(mut self, runner: impl ToolRunner + 'a) -> Self {
        self.runners.push(Box::new(runner));
        self
    }
}

impl ToolRunner for ToolSet<'_> {
    fn specs(&self) -> Vec<ToolSpec> {
        let mut all: Vec<ToolSpec> = Vec::new();
        for spec in self.runners.iter().flat_map(|r| r.specs()) {
            if !all.iter().any(|s| s.name == spec.name) {
                all.push(spec);
            }
        }
        all
    }

    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        match self.runners.iter_mut().find(|r| r.specs().iter().any(|s| s.name == call.name)) {
            Some(runner) => runner.run(call, stop),
            None => Err(format!("There is no tool called \"{}\".", call.name.chars().take(100).collect::<String>())),
        }
    }
}
