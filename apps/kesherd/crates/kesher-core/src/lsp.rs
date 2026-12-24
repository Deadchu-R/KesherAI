//! The C# language server (K71): csharp-ls of the script editor, held and framed by kesherd. The app keeps the page's
//! side (which editor gets what, the one `initialize`, when the server is idle: `lsp.ts`); here are only the program,
//! its two pipes and the LSP framing. kesherd builds the command line itself: the program is the one `dotnet tool`
//! installs for this user, the solution is found in the project, and a request names only the project (checked by
//! [`crate::guard`]). A session nobody asks about for [`IDLE`] ends, so a closed app leaves no server behind.

use std::collections::VecDeque;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use crate::protocol::TOKEN_ENV;
use crate::pty;

/// The most servers at once.
const MAX_SESSIONS: usize = 4;
/// A session not asked about for this long is ended.
const IDLE: Duration = Duration::from_secs(120);
/// The largest message of the server.
const MAX_MESSAGE: usize = 32 * 1024 * 1024;
/// The reading stops while this much waits to be taken.
const MAX_WAITING: usize = 32 * 1024 * 1024;
/// About the most of one answer.
const MAX_ANSWER: usize = 8 * 1024 * 1024;

/// Takes the whole messages off the front of `buf` (`Content-Length` framing). False: the stream cannot be followed.
fn unframe(buf: &mut Vec<u8>, out: &mut Vec<String>) -> bool {
    loop {
        let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") else { return buf.len() <= 64 * 1024 };
        let head = String::from_utf8_lossy(&buf[..end]).to_ascii_lowercase();
        let length = head.split("content-length:").nth(1).map(|v| v.trim_start().chars().take_while(char::is_ascii_digit).collect::<String>());
        let Some(length) = length.filter(|d| !d.is_empty()) else {
            buf.drain(..end + 4);
            continue;
        };
        let Some(length) = length.parse::<usize>().ok().filter(|&n| n <= MAX_MESSAGE) else { return false };
        if buf.len() < end + 4 + length {
            return true;
        }
        out.push(String::from_utf8_lossy(&buf[end + 4..end + 4 + length]).into_owned());
        buf.drain(..end + 4 + length);
    }
}

/// The solution of a project, as `solutionOf` in `lsp.ts`: the first `.sln` by name, else the first `.slnx`.
fn solution(project: &Path) -> Option<PathBuf> {
    let mut names: Vec<String> = std::fs::read_dir(project).ok()?.flatten().filter_map(|e| e.file_name().into_string().ok()).collect();
    names.sort();
    let first = |ending: &str| names.iter().find(|n| n.to_lowercase().ends_with(ending));
    first(".sln").or_else(|| first(".slnx")).map(|n| project.join(n))
}

/// Where `dotnet tool install --global csharp-ls` puts the server.
pub(crate) fn server_path() -> Option<PathBuf> {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?;
    let exe = Path::new(&home).join(".dotnet").join("tools").join(if cfg!(windows) { "csharp-ls.exe" } else { "csharp-ls" });
    exe.is_file().then_some(exe)
}

struct State {
    waiting: VecDeque<String>,
    bytes: usize,
    ended: bool,
    asked: Instant,
}

struct Session {
    pid: u32,
    stdin: Mutex<ChildStdin>,
    state: Mutex<State>,
    changed: Condvar,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Session {
    fn finish(&self) {
        lock(&self.state).ended = true;
        self.changed.notify_all();
    }
}

/// The table of servers: the last number given, and every session with its number.
type Table = (u64, Vec<(u64, Arc<Session>)>);

/// The servers at work.
pub(crate) struct Servers {
    table: Mutex<Table>,
}

/// The daemon's servers.
pub(crate) static SERVERS: Servers = Servers { table: Mutex::new((0, Vec::new())) };

impl Servers {
    fn find(&self, id: u64) -> Option<Arc<Session>> {
        let found = lock(&self.table).1.iter().find(|(n, _)| *n == id).map(|(_, s)| s.clone())?;
        lock(&found.state).asked = Instant::now();
        Some(found)
    }

    /// Starts `exe` on `project` and answers the session's number.
    pub(crate) fn open(&'static self, exe: &Path, project: &Path) -> Result<u64, &'static str> {
        if !project.is_dir() {
            return Err("no such project folder");
        }
        let mut table = lock(&self.table);
        if table.1.len() >= MAX_SESSIONS {
            return Err("too many language servers");
        }
        let mut command = Command::new(exe);
        if let Some(sln) = solution(project) {
            command.arg("--solution").arg(sln);
        }
        command.current_dir(project).env_remove(TOKEN_ENV).env("DOTNET_CLI_TELEMETRY_OPTOUT", "1");
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
        let mut child = command.spawn().map_err(|_| "the language server did not start")?;
        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else { return Err("the language server has no pipes") };
        let pid = child.id();
        pty::track(pid);
        let state = State { waiting: VecDeque::new(), bytes: 0, ended: false, asked: Instant::now() };
        let session = Arc::new(Session { pid, stdin: Mutex::new(stdin), state: Mutex::new(state), changed: Condvar::new() });
        table.0 += 1;
        let id = table.0;
        table.1.push((id, session.clone()));
        drop(table);
        let reader = session.clone();
        thread::spawn(move || read(&reader, stdout, child));
        thread::spawn(move || self.watch(id, &session));
        Ok(id)
    }

    /// Ends an idle session, and an ended one nobody took the rest of.
    fn watch(&self, id: u64, session: &Session) {
        loop {
            thread::sleep(Duration::from_secs(5));
            if !lock(&self.table).1.iter().any(|(n, _)| *n == id) {
                return;
            }
            if lock(&session.state).asked.elapsed() > IDLE {
                self.close(id);
                return;
            }
        }
    }

    /// Writes one message to the server, framed.
    pub(crate) fn send(&self, id: u64, message: &str) -> bool {
        let Some(session) = self.find(id) else { return false };
        if lock(&session.state).ended {
            return false;
        }
        let mut stdin = lock(&session.stdin);
        write!(stdin, "Content-Length: {}\r\n\r\n{message}", message.len()).and_then(|()| stdin.flush()).is_ok()
    }

    /// The messages that wait, after at most `wait` for the first, and whether the server still runs.
    pub(crate) fn receive(&self, id: u64, wait: Duration) -> Option<(Vec<String>, bool)> {
        let session = self.find(id)?;
        let state = lock(&session.state);
        let (mut state, _) = session.changed.wait_timeout_while(state, wait, |s| s.waiting.is_empty() && !s.ended).unwrap_or_else(PoisonError::into_inner);
        let (mut out, mut size) = (Vec::new(), 0);
        while size < MAX_ANSWER {
            let Some(message) = state.waiting.pop_front() else { break };
            size += message.len();
            state.bytes -= message.len();
            out.push(message);
        }
        state.asked = Instant::now();
        let open = !state.ended || !state.waiting.is_empty();
        drop(state);
        session.changed.notify_all();
        Some((out, open))
    }

    /// Ends a session and its server.
    pub(crate) fn close(&self, id: u64) -> bool {
        let session = {
            let mut table = lock(&self.table);
            let Some(at) = table.1.iter().position(|(n, _)| *n == id) else { return false };
            table.1.remove(at).1
        };
        // A server that ended on its own was already reaped: its number may be another's by now.
        if !lock(&session.state).ended {
            pty::kill_tree(session.pid);
        }
        session.finish();
        true
    }
}

/// The server's output into the session's queue, until it ends.
fn read(session: &Session, mut stdout: impl Read, mut child: Child) {
    let (mut buf, mut block) = (Vec::new(), vec![0; 64 * 1024]);
    let mut messages = Vec::new();
    while let Ok(n @ 1..) = stdout.read(&mut block) {
        buf.extend_from_slice(&block[..n]);
        let follows = unframe(&mut buf, &mut messages);
        if !messages.is_empty() {
            let mut state = lock(&session.state);
            for message in messages.drain(..) {
                state.bytes += message.len();
                state.waiting.push_back(message);
            }
            session.changed.notify_all();
            drop(session.changed.wait_while(state, |s| s.bytes > MAX_WAITING && !s.ended));
        }
        if !follows || lock(&session.state).ended {
            break;
        }
    }
    // Its output is over: end what it started too, while the number is still its own.
    let mut state = lock(&session.state);
    if !state.ended {
        pty::kill_tree(session.pid);
        state.ended = true;
    }
    drop(state);
    let _ = child.wait();
    pty::untrack(session.pid);
    session.changed.notify_all();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_are_taken_off_the_stream() {
        let mut buf = b"Content-Length: 2\r\n\r\n{}Content-Type: x\r\n\r\ncontent-length:4\r\n\r\n\"ab".to_vec();
        let mut out = Vec::new();
        assert!(unframe(&mut buf, &mut out));
        assert_eq!(out, ["{}"]);
        buf.push(b'"');
        assert!(unframe(&mut buf, &mut out));
        assert_eq!(out, ["{}", "\"ab\""]);
        assert!(buf.is_empty());
        assert!(!unframe(&mut b"Content-Length: 999999999999\r\n\r\n".to_vec(), &mut out));
    }

    #[cfg(unix)]
    #[test]
    fn a_server_gets_the_solution_and_its_answers_come_back() {
        use std::os::unix::fs::PermissionsExt;
        static TABLE: Servers = Servers { table: Mutex::new((0, Vec::new())) };
        let dir = std::env::temp_dir().join(format!("kesherd-lsp-{}", std::process::id()));
        let project = dir.join("project");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::write(project.join("Game.slnx"), "").unwrap();
        std::fs::write(project.join("Game.sln"), "").unwrap();
        let exe = dir.join("fake-ls");
        // Says its arguments and whether it was given the token, then echoes its input.
        let script = "#!/bin/sh\nsay() { printf 'Content-Length: %s\\r\\n\\r\\n%s' ${#1} \"$1\"; }\nsay \"$* [$KESHERD_TOKEN] $DOTNET_CLI_TELEMETRY_OPTOUT\"\nexec cat\n";
        std::fs::write(&exe, script).unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o700)).unwrap();
        // Another test's spawn may still hold the new file open for writing.
        let id = (0..50).find_map(|_| TABLE.open(&exe, &project).ok().or_else(|| { thread::sleep(Duration::from_millis(20)); None })).unwrap();
        let mut got = Vec::new();
        let mut take = |want: usize| {
            for _ in 0..50 {
                got.extend(TABLE.receive(id, Duration::from_millis(200)).unwrap().0);
                if got.len() >= want {
                    break;
                }
            }
            got.clone()
        };
        assert_eq!(take(1), [format!("--solution {} [] 1", project.join("Game.sln").display())]);
        assert!(TABLE.send(id, "{\"id\":1}"));
        assert_eq!(take(2)[1], "{\"id\":1}");
        assert!(TABLE.close(id));
        assert!(!TABLE.send(id, "{}"));
        assert!(TABLE.receive(id, Duration::ZERO).is_none());
        let _ = std::fs::remove_dir_all(dir);
    }
}
