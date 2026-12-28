//! The process runner of the task executors (K13): the real [`ProcessRunner`]. A program gets its arguments as given
//! (never a shell), its own process group, and not the service's token. Output is read on threads into a bounded queue,
//! so a program that prints more than is taken waits instead of filling memory. Stopping a run, or dropping the runner,
//! kills the program with what it started, and so does kesherd when it is told to stop. A runner made by
//! [`SystemRunner::given_environment_only`] passes on none of the service's variables. A program that is sent more while
//! it runs (Claude Code's stream-json input) is started through [`InputRunner`]. Nothing in the service starts one yet.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{channel, sync_channel, Receiver, Sender, SyncSender, TryRecvError};
use std::thread;
use std::time::{Duration, Instant};

use super::api::{ProcessRunner, RunEvent, RunSpec};
use crate::protocol::TOKEN_ENV;
use crate::pty::{kill_tree, track, untrack};

/// Pieces of output kept until they are taken (each at most [`CHUNK`] bytes).
const QUEUED: usize = 256;
const CHUNK: usize = 8192;
/// How long after the program ended its output may still be held open by what it started.
const GRACE: Duration = Duration::from_secs(2);

/// A runner whose programs can be sent more on their input while they run.
pub trait InputRunner: ProcessRunner {
    /// Starts a program, writes `spec.stdin` and leaves its input open.
    fn start_open(&mut self, spec: &RunSpec) -> Result<u64, String>;
    /// Writes more; false when the program ended or its input is closed.
    fn send(&mut self, run: u64, text: String) -> bool;
    /// Closes the input, after what was sent is written.
    fn close_input(&mut self, run: u64);
}

struct Run {
    child: Child,
    input: Option<Sender<String>>,
    output: Receiver<RunEvent>,
    code: Option<Option<i32>>,
    ended: Option<Instant>,
    stopped: bool,
}

/// Runs real programs.
#[derive(Default)]
pub struct SystemRunner {
    runs: BTreeMap<u64, Run>,
    next: u64,
    given_env_only: bool,
}

impl SystemRunner {
    /// A runner whose programs get exactly the variables of their [`RunSpec`], for one that must not see the service's
    /// own (a coder CLI that would use an API key left there; `codexEnv` of codex-exec.ts).
    pub fn given_environment_only() -> Self {
        let mut runner = Self::default();
        runner.given_env_only = true;
        runner
    }
}

/// The bytes that are whole characters, as text; what is left begins an unfinished one.
fn take_text(pending: &mut Vec<u8>, last: bool) -> String {
    let mut keep = 0;
    if !last {
        // An unfinished character is at most its last three bytes.
        for back in 1..=pending.len().min(3) {
            let b = pending[pending.len() - back];
            if b & 0xC0 != 0x80 {
                let width = match b {
                    0xC2..=0xDF => 2,
                    0xE0..=0xEF => 3,
                    0xF0..=0xF4 => 4,
                    _ => 1,
                };
                if width > back {
                    keep = back;
                }
                break;
            }
        }
    }
    let rest = pending.split_off(pending.len() - keep);
    let text = String::from_utf8_lossy(pending).into_owned();
    *pending = rest;
    text
}

fn pump(mut from: impl Read + Send + 'static, to: SyncSender<RunEvent>, event: fn(String) -> RunEvent) {
    thread::spawn(move || {
        let (mut buf, mut pending) = ([0u8; CHUNK], Vec::new());
        loop {
            let n = match from.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            };
            pending.extend_from_slice(&buf[..n]);
            let text = take_text(&mut pending, false);
            if !text.is_empty() && to.send(event(text)).is_err() {
                return;
            }
        }
        if !pending.is_empty() {
            let _ = to.send(event(take_text(&mut pending, true)));
        }
    });
}

impl SystemRunner {
    fn launch(&mut self, spec: &RunSpec, open: bool) -> Result<u64, String> {
        let mut command = Command::new(&spec.program);
        if self.given_env_only {
            command.env_clear();
        }
        command
            .args(&spec.args)
            .current_dir(&spec.cwd)
            .envs(spec.env.iter().map(|(k, v)| (k, v)))
            .env_remove(TOKEN_ENV)
            .stdin(if open || spec.stdin.is_some() { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        // No console window.
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
        let mut child = command.spawn().map_err(|e| format!("the program could not start: {e}"))?;
        // Listed, so kesherd ends it too when it is told to stop.
        track(child.id());
        let input = child.stdin.take().and_then(|mut pipe| {
            let (to, from) = channel::<String>();
            if let Some(text) = spec.stdin.clone() {
                let _ = to.send(text);
            }
            // On a thread: a program may print before it reads. The pipe closes when the last sender is gone.
            thread::spawn(move || {
                for text in from {
                    if pipe.write_all(text.as_bytes()).is_err() {
                        break;
                    }
                }
            });
            open.then_some(to)
        });
        let (send, output) = sync_channel(QUEUED);
        if let Some(out) = child.stdout.take() {
            pump(out, send.clone(), RunEvent::Stdout);
        }
        if let Some(err) = child.stderr.take() {
            pump(err, send, RunEvent::Stderr);
        }
        let run = self.next;
        self.next += 1;
        self.runs.insert(run, Run { child, input, output, code: None, ended: None, stopped: false });
        Ok(run)
    }
}

impl InputRunner for SystemRunner {
    fn start_open(&mut self, spec: &RunSpec) -> Result<u64, String> {
        self.launch(spec, true)
    }

    fn send(&mut self, run: u64, text: String) -> bool {
        let Some(r) = self.runs.get_mut(&run) else { return false };
        r.code.is_none() && !r.stopped && r.input.as_ref().is_some_and(|input| input.send(text).is_ok())
    }

    fn close_input(&mut self, run: u64) {
        if let Some(r) = self.runs.get_mut(&run) {
            r.input = None;
        }
    }
}

impl ProcessRunner for SystemRunner {
    fn start(&mut self, spec: &RunSpec) -> Result<u64, String> {
        self.launch(spec, false)
    }

    fn poll(&mut self, run: u64) -> Vec<RunEvent> {
        let Some(r) = self.runs.get_mut(&run) else { return Vec::new() };
        if r.code.is_none() {
            if let Ok(Some(status)) = r.child.try_wait() {
                r.code = Some(status.code());
                r.ended = Some(Instant::now());
            }
        }
        let mut events = Vec::new();
        let closed = loop {
            // At most one queue's worth a call, so a program that never stops printing cannot hold the caller.
            if events.len() >= QUEUED {
                break false;
            }
            match r.output.try_recv() {
                Ok(event) => events.push(event),
                Err(TryRecvError::Empty) => break false,
                Err(TryRecvError::Disconnected) => break true,
            }
        };
        let Some(code) = r.code else { return events };
        let held = !closed && events.is_empty() && r.ended.is_some_and(|at| at.elapsed() >= GRACE);
        if held {
            // What it left running keeps the output open.
            kill_tree(r.child.id());
        }
        if closed || held {
            events.push(RunEvent::Exit(if r.stopped { None } else { code }));
            untrack(r.child.id());
            self.runs.remove(&run);
        }
        events
    }

    fn stop(&mut self, run: u64) {
        let Some(r) = self.runs.get_mut(&run) else { return };
        if r.code.is_none() {
            r.stopped = true;
        }
        kill_tree(r.child.id());
        let _ = r.child.kill();
    }
}

impl Drop for SystemRunner {
    fn drop(&mut self) {
        let ids: Vec<u64> = self.runs.keys().copied().collect();
        for run in ids {
            self.stop(run);
            if let Some(mut r) = self.runs.remove(&run) {
                let _ = r.child.wait();
                untrack(r.child.id());
            }
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn sh(script: &str, args: &[&str], stdin: Option<&str>) -> RunSpec {
        let mut all = vec!["-c".to_string(), script.to_string(), "fake".to_string()];
        all.extend(args.iter().map(|a| a.to_string()));
        RunSpec { program: "/bin/sh".into(), args: all, cwd: "/".into(), env: vec![("GIVEN".into(), "yes".into()), (TOKEN_ENV.into(), "secret".into())], stdin: stdin.map(str::to_string) }
    }

    fn finish(runner: &mut SystemRunner, run: u64) -> (String, String, Option<i32>) {
        let (mut out, mut err) = (String::new(), String::new());
        let end = Instant::now() + Duration::from_secs(20);
        while Instant::now() < end {
            for event in runner.poll(run) {
                match event {
                    RunEvent::Stdout(t) => out.push_str(&t),
                    RunEvent::Stderr(t) => err.push_str(&t),
                    RunEvent::Exit(code) => return (out, err, code),
                }
            }
            thread::sleep(Duration::from_millis(5));
        }
        panic!("the program did not end");
    }

    #[test]
    fn arguments_input_folder_and_environment_arrive_as_given() {
        let mut runner = SystemRunner::default();
        let script = r#"printf '[%s]' "$@"; pwd; echo "$GIVEN ${KESHERD_TOKEN:-no-token}"; cat; echo oops >&2; exit 3"#;
        let run = runner.start(&sh(script, &["a b", "$HOME;x"], Some("שלום"))).unwrap();
        assert_eq!(finish(&mut runner, run), ("[a b][$HOME;x]/\nyes no-token\nשלום".to_string(), "oops\n".to_string(), Some(3)));
        assert!(runner.poll(run).is_empty());
    }

    #[test]
    fn a_runner_of_the_given_environment_passes_nothing_else_on() {
        let mut runner = SystemRunner::given_environment_only();
        let run = runner.start(&sh(r#"echo "$GIVEN ${HOME:-none} ${KESHERD_TOKEN:-none}""#, &[], None)).unwrap();
        assert_eq!(finish(&mut runner, run).0, "yes none none\n");
    }

    #[test]
    fn stop_ends_the_program_and_what_it_started() {
        let mut runner = SystemRunner::default();
        let run = runner.start(&sh("sleep 60 & echo up; wait", &[], None)).unwrap();
        thread::sleep(Duration::from_millis(200));
        runner.stop(run);
        let from = Instant::now();
        assert_eq!(finish(&mut runner, run).2, None);
        assert!(from.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn a_child_that_holds_the_output_does_not_hold_the_end() {
        let mut runner = SystemRunner::default();
        let run = runner.start(&sh("sleep 60 & echo up", &[], None)).unwrap();
        assert_eq!(finish(&mut runner, run), ("up\n".to_string(), String::new(), Some(0)));
    }

    #[test]
    fn a_missing_program_and_a_split_character() {
        assert!(SystemRunner::default().start(&RunSpec { program: "/no/such".into(), args: vec![], cwd: "/".into(), env: vec![], stdin: None }).is_err());
        let mut pending = vec![b'a', 0xD7];
        assert_eq!(take_text(&mut pending, false), "a");
        pending.push(0xA9);
        assert_eq!(take_text(&mut pending, false), "ש");
    }
}
