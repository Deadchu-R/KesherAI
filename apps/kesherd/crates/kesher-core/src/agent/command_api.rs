//! Interfaces of the agent's commands: whether a call may run (packages/agent/src/permissions.ts) and running it
//! (packages/agent/src/shell.ts), each with a fake for tests. The rules themselves are later items.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::json::Nullable;
use crate::{record, string_union};

string_union! {
    /// How much the agent may do without asking.
    PermissionMode { Plan => "plan", Ask => "ask", AutoEdit => "auto-edit", Auto => "auto", }
}

string_union! {
    /// How risky a tool is.
    ToolRisk { Safe => "safe", Read => "read", Write => "write", Exec => "exec", }
}

string_union! {
    /// What to do with a call.
    Action { Allow => "allow", Ask => "ask", Deny => "deny", }
}

record! {
    /// The verdict on a call; `reason` comes with `ask` and `deny`.
    PermissionVerdict { action: Action => "action", reason: Option<String> => "reason", }
}

/// What the policy looks at (the arguments of `decide`).
#[derive(Debug, Clone, PartialEq)]
pub struct CommandAsk<'a> {
    /// The session's permission mode.
    pub mode: PermissionMode,
    /// The tool's risk.
    pub risk: ToolRisk,
    /// Whether the user chose "always allow" for this tool.
    pub always_allowed: bool,
    /// For `exec` tools, the command line.
    pub command: Option<&'a str>,
    /// The project folder.
    pub workspace: Option<&'a str>,
}

/// Whether a call may run now.
pub trait CommandPolicy {
    /// The verdict.
    fn decide(&self, ask: &CommandAsk<'_>) -> PermissionVerdict;
}

record! {
    /// How a command ended. `code` is `null` when it did not start or was stopped; `status` is one line.
    ShellResult { output: String => "output", code: Nullable<f64> => "code", status: String => "status", }
}

/// A command to run through the system's shell.
#[derive(Debug, Clone, PartialEq)]
pub struct CommandSpec {
    /// The command line.
    pub command: String,
    /// The folder.
    pub cwd: String,
    /// How long it may run.
    pub timeout_ms: u64,
    /// Variables added to the environment.
    pub env: Vec<(String, String)>,
}

/// Runs commands.
pub trait CommandHost {
    /// Runs one to its end, its timeout or `stop`; `output` gets its text as it comes.
    fn run(&mut self, spec: &CommandSpec, stop: &AtomicBool, output: &mut dyn FnMut(&str)) -> ShellResult;
}

/// Answers what it was given, and records what was asked (the command lines).
#[derive(Debug, Default)]
pub struct FakeCommandPolicy {
    /// The next verdicts; with none left a call is denied.
    pub verdicts: std::cell::RefCell<VecDeque<PermissionVerdict>>,
    /// The commands asked about.
    pub asked: std::cell::RefCell<Vec<Option<String>>>,
}

impl CommandPolicy for FakeCommandPolicy {
    fn decide(&self, ask: &CommandAsk<'_>) -> PermissionVerdict {
        self.asked.borrow_mut().push(ask.command.map(str::to_string));
        self.verdicts.borrow_mut().pop_front().unwrap_or_else(|| PermissionVerdict { action: Action::Deny, reason: Some("no verdict was scripted".to_string()) })
    }
}

/// Runs nothing: each call takes the next result.
#[derive(Debug, Default)]
pub struct FakeCommandHost {
    /// The next results; with none left a command does not start.
    pub results: VecDeque<ShellResult>,
    /// What was run.
    pub ran: Vec<CommandSpec>,
}

impl CommandHost for FakeCommandHost {
    fn run(&mut self, spec: &CommandSpec, stop: &AtomicBool, output: &mut dyn FnMut(&str)) -> ShellResult {
        self.ran.push(spec.clone());
        let ended = |status: &str| ShellResult { output: String::new(), code: Nullable(None), status: status.to_string() };
        if stop.load(Ordering::Relaxed) {
            return ended("stopped");
        }
        let Some(result) = self.results.pop_front() else { return ended("could not start") };
        output(&result.output);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::test_lines::round_trip;
    use crate::json::{Value, Wire};

    const FIXTURES: &str = include_str!("../../tests/fixtures/store.jsonl");

    #[test]
    fn typescript_values_round_trip() {
        round_trip::<ShellResult>(FIXTURES, "ShellResult");
        for line in FIXTURES.lines().map(|l| Value::parse(l).unwrap()).filter(|l| l.get("fn").is_some()) {
            let (input, out) = (line.get("in").unwrap(), line.get("out").unwrap());
            assert!(PermissionMode::from_value(input.get("mode").unwrap()).is_some());
            assert!(ToolRisk::from_value(input.get("risk").unwrap()).is_some());
            assert_eq!(PermissionVerdict::from_value(out).unwrap().to_value().write(), out.write());
        }
    }

    #[test]
    fn the_fakes_behave() {
        let policy = FakeCommandPolicy::default();
        let ask = CommandAsk { mode: PermissionMode::Ask, risk: ToolRisk::Exec, always_allowed: false, command: Some("ls"), workspace: None };
        assert_eq!(policy.decide(&ask).action, Action::Deny);
        assert_eq!(*policy.asked.borrow(), [Some("ls".to_string())]);

        let mut host = FakeCommandHost::default();
        host.results.push_back(ShellResult { output: "a\n".into(), code: Nullable(Some(0.0)), status: "exit code 0".into() });
        let spec = CommandSpec { command: "ls".into(), cwd: "/w".into(), timeout_ms: 1000, env: vec![] };
        let mut seen = String::new();
        assert_eq!(host.run(&spec, &AtomicBool::new(false), &mut |t| seen.push_str(t)).code, Nullable(Some(0.0)));
        assert_eq!(seen, "a\n");
        assert_eq!(host.run(&spec, &AtomicBool::new(true), &mut |_| {}).status, "stopped");
    }
}
