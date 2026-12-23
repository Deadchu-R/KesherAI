//! The command host answers as `runShell` does: replays `fixtures/shell.jsonl`, which tools/identity/fixtures/shell.ts
//! writes.

mod golden;

#[cfg(unix)]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(unix)]
use std::time::Duration;

#[cfg(unix)]
use kesher_core::agent::command_api::{CommandHost, CommandSpec};
#[cfg(unix)]
use kesher_core::agent::shell_host::ShellHost;
use kesher_core::agent::shell_host::waits_for_input;
use kesher_core::json::Value;
#[cfg(unix)]
use kesher_core::json::Wire;

#[test]
fn reads_the_same_questions() {
    let mut seen = 0;
    for (line, case) in golden::cases("shell") {
        let Some(text) = case.get("text").and_then(Value::as_str) else { continue };
        assert_eq!(case.get("waits"), Some(&Value::Bool(waits_for_input(text))), "{line}");
        seen += 1;
    }
    assert!(seen > 10);
}

// The fixture's commands are `sh`'s.
#[cfg(unix)]
#[test]
fn commands_end_as_in_the_app() {
    for (line, case) in golden::cases("shell") {
        let Some(command) = case.get("command").and_then(Value::as_str) else { continue };
        let millis = |key| case.get(key).and_then(Value::as_f64).unwrap() as u64;
        let env = vec![("KESHER_X".to_string(), "from the project".to_string())];
        let spec = CommandSpec { command: command.to_string(), cwd: "/".to_string(), timeout_ms: millis("timeoutMs"), env };
        let mut seen = String::new();
        let mut host = ShellHost { input_wait: Duration::from_millis(millis("inputWaitMs")) };
        let got = host.run(&spec, &AtomicBool::new(false), &mut |t| seen.push_str(t));
        assert_eq!(got.to_value().write(), case.get("out").unwrap().write(), "{line}");
        assert_eq!(seen, got.output);
    }
}

#[cfg(unix)]
#[test]
fn a_stop_ends_the_command_and_what_it_started() {
    let stop = AtomicBool::new(false);
    let spec = CommandSpec { command: "sleep 30 & echo $!; wait".to_string(), cwd: "/".to_string(), timeout_ms: 20_000, env: vec![] };
    let got = ShellHost::default().run(&spec, &stop, &mut |_| stop.store(true, Ordering::Relaxed));
    assert_eq!(got.status, "Killed by stop. Exit code unknown.");
    let pid = got.output.trim();
    if cfg!(target_os = "linux") {
        std::thread::sleep(Duration::from_millis(100));
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap_or_default();
        assert!(stat.is_empty() || stat.contains(") Z "), "still running: {stat}");
    }
}
