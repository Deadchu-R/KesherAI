//! `/v1/pty`: a program in a pseudo-terminal, over a WebSocket. The only part of kesherd that runs what a request
//! names, so it is off unless kesherd was started with `--allow-pty` (docs/KESHERD.md says what that risks).
//!
//! One connection is one session: the upgrade starts the program, and the program and what it started are killed when
//! the program ends, the client leaves or kesherd is told to stop. The client sends text messages: `i<input>`,
//! `r<cols>x<rows>` and `k` (kill). kesherd sends `started`, `output` and `exit` events.

use std::io::{ErrorKind, Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::sync::mpsc::{sync_channel, Receiver, SyncSender, TryRecvError};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};

use crate::protocol::{json_string, Request, TOKEN_ENV};
use crate::websocket::{event_json, pong_frame, text_frame, Decoder, Incoming, CLOSE_POLICY};

/// The most sessions at once.
pub const MAX_SESSIONS: usize = 4;
/// The bytes of one `output` message before JSON escaping.
const CHUNK: usize = 4096;
/// The output chunks kept for a client that reads slowly (128 KiB); then the program waits.
const OUTPUT_CHUNKS: usize = 32;
/// The input messages kept for a program that does not read; one more closes the session.
const INPUT_MESSAGES: usize = 64;
/// The largest terminal side.
const MAX_SIDE: u16 = 1000;

/// What to run, checked.
#[derive(Debug, PartialEq)]
pub struct PtyRequest {
    /// The program (a path, or a name looked up in `PATH`).
    pub program: String,
    /// Its arguments, in order (`arg`, repeated).
    pub args: Vec<String>,
    /// The folder it starts in, a full path.
    pub cwd: PathBuf,
    /// Columns.
    pub cols: u16,
    /// Rows.
    pub rows: u16,
}

fn side(value: &str) -> Option<u16> {
    value.parse().ok().filter(|n| (1..=MAX_SIDE).contains(n))
}

impl PtyRequest {
    /// Reads `program`, `arg`…, `cwd`, `cols` and `rows`; the error is the fixed text of a 400.
    pub fn from_request(req: &Request) -> Result<Self, &'static str> {
        let program = req.query_value("program").filter(|p| !p.trim().is_empty()).ok_or("program is missing")?;
        let args = req.query_values("arg").ok_or("an arg is badly encoded")?;
        let cwd = req.query_value("cwd").map(PathBuf::from).filter(|p| p.is_absolute()).ok_or("cwd must be a full path")?;
        let size = |name, or| req.query_value(name).map_or(Some(or), |v| side(&v)).ok_or("cols and rows must be 1 to 1000");
        Ok(PtyRequest { program, args, cwd, cols: size("cols", 80)?, rows: size("rows", 24)? })
    }
}

/// One message from the client.
#[derive(Debug, PartialEq)]
enum Command<'a> {
    Input(&'a str),
    Resize(u16, u16),
    Kill,
}

fn command(text: &str) -> Option<Command<'_>> {
    let rest = text.get(1..)?;
    match text.as_bytes().first()? {
        b'i' => Some(Command::Input(rest)),
        b'r' => rest.split_once('x').and_then(|(c, r)| Some(Command::Resize(side(c)?, side(r)?))),
        b'k' if rest.is_empty() => Some(Command::Kill),
        _ => None,
    }
}

/// Takes the text out of the bytes read so far; a character cut at the end stays for the next read. Bytes that are not
/// UTF-8 become U+FFFD.
pub(crate) fn take_text(pending: &mut Vec<u8>) -> String {
    let mut out = String::new();
    let mut at = 0;
    while at < pending.len() {
        match std::str::from_utf8(&pending[at..]) {
            Ok(text) => {
                out.push_str(text);
                at = pending.len();
            }
            Err(e) => {
                let valid = at + e.valid_up_to();
                out.push_str(&String::from_utf8_lossy(&pending[at..valid]));
                let Some(bad) = e.error_len() else {
                    at = valid;
                    break;
                };
                out.push('\u{fffd}');
                at = valid + bad;
            }
        }
    }
    pending.drain(..at);
    out
}

/// The process ids of the sessions' programs, for a kesherd that is told to stop.
static LEADERS: Mutex<Vec<u32>> = Mutex::new(Vec::new());

fn leaders() -> std::sync::MutexGuard<'static, Vec<u32>> {
    LEADERS.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(unix)]
mod unix {
    use std::sync::atomic::{AtomicI32, Ordering};

    const SIGKILL: i32 = 9;
    static STOP: AtomicI32 = AtomicI32::new(0);

    // std already links the C library; these spare a dependency.
    extern "C" {
        fn kill(pid: i32, signal: i32) -> i32;
        fn signal(signal: i32, handler: usize) -> usize;
        fn raise(signal: i32) -> i32;
    }

    extern "C" fn note(signal: i32) {
        STOP.store(signal, Ordering::SeqCst);
    }

    /// The processes of the session `leader` leads, and their children wherever they went.
    #[cfg(target_os = "linux")]
    fn members(leader: i32) -> Vec<i32> {
        // (pid, parent, session) of every process.
        let all: Vec<(i32, i32, i32)> = std::fs::read_dir("/proc")
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| {
                let pid: i32 = e.file_name().to_str()?.parse().ok()?;
                let stat = std::fs::read_to_string(e.path().join("stat")).ok()?;
                // After "(name)": state, parent, group, session.
                let mut fields = stat.rsplit_once(')')?.1.split_whitespace().skip(1);
                let parent = fields.next()?.parse().ok()?;
                let session = fields.nth(1)?.parse().ok()?;
                Some((pid, parent, session))
            })
            .collect();
        let mut found: Vec<i32> = all.iter().filter(|p| p.0 == leader || p.2 == leader).map(|p| p.0).collect();
        let mut next = 0;
        while next < found.len() {
            let parent = found[next];
            let children: Vec<i32> = all.iter().filter(|p| p.1 == parent && !found.contains(&p.0)).map(|p| p.0).collect();
            found.extend(children);
            next += 1;
        }
        found
    }

    #[cfg(not(target_os = "linux"))]
    fn members(_leader: i32) -> Vec<i32> {
        Vec::new()
    }

    pub fn kill_tree(leader: u32) {
        let Ok(leader) = i32::try_from(leader) else { return };
        if leader <= 1 {
            return;
        }
        // Listed before anything dies: a child of a dead process gets another parent.
        let found = members(leader);
        // SAFETY: plain system calls with numbers; a process that is already gone is an ignored error.
        unsafe {
            kill(-leader, SIGKILL);
            for pid in found.into_iter().chain(members(leader)) {
                kill(pid, SIGKILL);
            }
        }
    }

    /// On SIGHUP, SIGINT or SIGTERM: kills every session, then ends as the signal would have.
    pub fn on_stop(kill_all: fn()) {
        for number in [1, 2, 15] {
            // SAFETY: the handler only stores a number in an atomic.
            unsafe { signal(number, note as *const () as usize) };
        }
        std::thread::spawn(move || loop {
            let number = STOP.load(Ordering::SeqCst);
            if number != 0 {
                kill_all();
                // SAFETY: restores the default action (0) and sends the same signal again.
                unsafe {
                    signal(number, 0);
                    raise(number);
                }
                std::process::exit(128 + number);
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        });
    }
}

#[cfg(unix)]
pub use unix::kill_tree;

/// Windows: `taskkill /T` ends the program and what it started; closing the pseudo console ends what is left on it.
#[cfg(windows)]
pub fn kill_tree(leader: u32) {
    let system = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let _ = std::process::Command::new(PathBuf::from(system).join("System32").join("taskkill.exe"))
        .args(["/T", "/F", "/PID", &leader.to_string()])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

/// Kills the sessions' processes when kesherd is told to stop (SIGHUP, SIGINT, SIGTERM). On Windows the pseudo consoles
/// close with the process, which ends what runs on them.
pub fn kill_sessions_on_stop() {
    #[cfg(unix)]
    unix::on_stop(|| leaders().iter().for_each(|&pid| kill_tree(pid)));
}

/// Lists a process that is not in a pseudo-terminal ([`crate::agent::shell_host`]) with the sessions' programs, so
/// kesherd kills it too when it is told to stop.
pub(crate) fn track(pid: u32) {
    leaders().push(pid);
}

/// Takes it off the list.
pub(crate) fn untrack(pid: u32) {
    leaders().retain(|&p| p != pid);
}

/// How many processes kesherd started and still tracks.
pub(crate) fn tracked_count() -> usize {
    leaders().len()
}

#[cfg(all(test, unix))]
pub(crate) fn is_tracked(pid: u32) -> bool {
    leaders().contains(&pid)
}

/// Kills every process on the list and what they started (only programs kesherd started are ever on it).
pub(crate) fn kill_all_tracked() {
    let pids = leaders().clone();
    pids.into_iter().for_each(kill_tree);
}

/// Kills a tracked process and what it started.
pub(crate) fn kill_tracked(pid: u32) {
    kill_tree(pid);
}

/// A running program. Dropping it kills what is left of it.
pub struct PtySession {
    child: Box<dyn Child + Send + Sync>,
    pid: u32,
    master: Option<Box<dyn MasterPty + Send>>,
    input: SyncSender<Vec<u8>>,
    output: Receiver<Vec<u8>>,
    killed: bool,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }
}

impl PtySession {
    /// Starts the program in a new pseudo-terminal, without kesherd's token in its environment.
    pub fn spawn(request: &PtyRequest) -> Result<Self, &'static str> {
        Self::spawn_with(request, &[])
    }

    /// [`PtySession::spawn`] with variables added to the program's environment.
    pub(crate) fn spawn_with(request: &PtyRequest, env: &[(String, String)]) -> Result<Self, &'static str> {
        const FAILED: &str = "the program could not be started";
        if !request.cwd.is_dir() {
            return Err("cwd is not a folder");
        }
        let pair = native_pty_system().openpty(size(request.cols, request.rows)).map_err(|_| "no pseudo-terminal")?;
        let mut line = CommandBuilder::new(&request.program);
        line.args(&request.args);
        line.cwd(&request.cwd);
        for (name, value) in env {
            line.env(name, value);
        }
        line.env_remove(TOKEN_ENV);
        let mut reader = pair.master.try_clone_reader().map_err(|_| "no pseudo-terminal")?;
        let mut writer = pair.master.take_writer().map_err(|_| "no pseudo-terminal")?;
        let mut child = pair.slave.spawn_command(line).map_err(|_| FAILED)?;
        drop(pair.slave);
        let Some(pid) = child.process_id() else {
            let _ = child.kill();
            return Err(FAILED);
        };
        leaders().push(pid);
        let (output_tx, output) = sync_channel(OUTPUT_CHUNKS);
        thread::spawn(move || {
            let mut chunk = [0u8; CHUNK];
            let mut wanted = true;
            // Read to the end even when nobody listens: closing a Windows pseudo console waits for that.
            while let Ok(n @ 1..) = reader.read(&mut chunk) {
                wanted = wanted && output_tx.send(chunk[..n].to_vec()).is_ok();
            }
        });
        let (input, input_rx) = sync_channel::<Vec<u8>>(INPUT_MESSAGES);
        thread::spawn(move || {
            for bytes in input_rx {
                if writer.write_all(&bytes).and_then(|()| writer.flush()).is_err() {
                    break;
                }
            }
        });
        Ok(PtySession { child, pid, master: Some(pair.master), input, output, killed: false })
    }

    /// Queues typed bytes; `false` when the program has not read the earlier ones.
    pub(crate) fn send(&self, bytes: Vec<u8>) -> bool {
        self.input.try_send(bytes).is_ok()
    }

    pub(crate) fn resize(&self, cols: u16, rows: u16) {
        if let Some(master) = &self.master {
            let _ = master.resize(size(cols, rows));
        }
    }

    /// The next piece of output, if one is waiting.
    pub(crate) fn next_output(&self) -> Result<Vec<u8>, TryRecvError> {
        self.output.try_recv()
    }

    /// The exit code once the program ended; what it left running is then killed.
    pub(crate) fn exit_code(&mut self) -> Option<u32> {
        let code = self.child.try_wait().ok().flatten()?.exit_code();
        self.kill();
        Some(code)
    }

    fn kill(&mut self) {
        if !self.killed {
            self.killed = true;
            kill_tree(self.pid);
        }
    }

    /// Closes the terminal on its own thread (on Windows closing can wait for the output to be read).
    pub(crate) fn close_terminal(&mut self) {
        if let Some(master) = self.master.take() {
            thread::spawn(move || drop(master));
        }
    }

    /// Carries the session over an upgraded connection until the program ends (then `exit` is sent and `Ok(None)`
    /// returned), or the client leaves or breaks the protocol (`Ok(code)` to close with).
    pub fn serve(mut self, stream: &mut TcpStream) -> std::io::Result<Option<u16>> {
        stream.write_all(&text_frame(&event_json("started", &format!("{{\"pid\":{}}}", self.pid))))?;
        stream.set_read_timeout(Some(Duration::from_millis(10)))?;
        let mut decoder = Decoder::default();
        let mut chunk = [0u8; 4096];
        let mut pending = Vec::new();
        let mut ended: Option<(u32, Instant)> = None;
        loop {
            let mut drained = false;
            for _ in 0..OUTPUT_CHUNKS {
                match self.output.try_recv() {
                    Ok(bytes) => {
                        pending.extend_from_slice(&bytes);
                        let text = take_text(&mut pending);
                        if !text.is_empty() {
                            stream.write_all(&text_frame(&event_json("output", &format!("{{\"text\":{}}}", json_string(&text)))))?;
                        }
                    }
                    Err(TryRecvError::Empty) => break,
                    Err(TryRecvError::Disconnected) => {
                        drained = true;
                        break;
                    }
                }
            }
            if let Some((code, at)) = ended {
                // What it started may hold the terminal open: a moment for the last output, then close it.
                if at.elapsed() > Duration::from_millis(200) {
                    self.close_terminal();
                }
                if drained || at.elapsed() > Duration::from_millis(1500) {
                    stream.write_all(&text_frame(&event_json("exit", &format!("{{\"code\":{code}}}"))))?;
                    return Ok(None);
                }
            } else if let Some(status) = self.child.try_wait()? {
                ended = Some((status.exit_code(), Instant::now()));
                self.kill();
            }
            match stream.read(&mut chunk) {
                Ok(0) => return Ok(None),
                Ok(n) => decoder.push(&chunk[..n]),
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted) => {}
                Err(e) => return Err(e),
            }
            loop {
                match decoder.next_message() {
                    Ok(None) => break,
                    Ok(Some(Incoming::Ping(payload))) => stream.write_all(&pong_frame(&payload))?,
                    Ok(Some(Incoming::Close(code))) => return Ok(code),
                    Ok(Some(Incoming::Text(text))) => match command(&text) {
                        Some(Command::Input(input)) if ended.is_none() => {
                            if self.input.try_send(input.as_bytes().to_vec()).is_err() {
                                return Ok(Some(CLOSE_POLICY));
                            }
                        }
                        Some(Command::Resize(cols, rows)) => {
                            if let Some(master) = &self.master {
                                let _ = master.resize(size(cols, rows));
                            }
                        }
                        // The exit event follows, as when the program ends by itself.
                        Some(Command::Kill) => self.kill(),
                        Some(Command::Input(_)) => {}
                        None => return Ok(Some(CLOSE_POLICY)),
                    },
                    Err(code) => return Ok(Some(code)),
                }
            }
        }
    }
}

impl Drop for PtySession {
    fn drop(&mut self) {
        // Killed before the terminal and the writer close, so nothing half typed can run.
        self.kill();
        let _ = self.child.kill();
        let _ = self.child.wait();
        leaders().retain(|&pid| pid != self.pid);
        self.close_terminal();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::parse_request;

    #[test]
    fn checks_the_query_and_the_messages() {
        let from = |query: &str| PtyRequest::from_request(&parse_request(format!("GET /v1/pty?{query} HTTP/1.1").as_bytes()).unwrap());
        let cwd = if cfg!(windows) { "C%3A%5C" } else { "%2F" };
        let ok = from(&format!("program=sh&arg=-c&arg=a+b&cwd={cwd}&cols=100")).unwrap();
        assert_eq!((ok.args, ok.cols, ok.rows), (vec!["-c".to_string(), "a b".to_string()], 100, 24));
        assert!(from(&format!("cwd={cwd}")).is_err());
        assert!(from("program=sh&cwd=rel").is_err());
        assert!(from(&format!("program=sh&cwd={cwd}&rows=0")).is_err());
        assert!(from(&format!("program=sh&cwd={cwd}&arg=%zz")).is_err());
        assert_eq!(command("ils\r"), Some(Command::Input("ls\r")));
        assert_eq!(command("r120x40"), Some(Command::Resize(120, 40)));
        assert_eq!(command("k"), Some(Command::Kill));
        for no in ["", "x", "r0x1", "r5", "kill", "\u{5d0}"] {
            assert_eq!(command(no), None, "{no}");
        }
    }

    #[test]
    fn keeps_a_cut_character_for_the_next_read() {
        let mut pending = b"a\xd7".to_vec();
        assert_eq!(take_text(&mut pending), "a");
        pending.push(0x90);
        pending.extend_from_slice(b"\xffb");
        assert_eq!(take_text(&mut pending), "\u{5d0}\u{fffd}b");
        assert!(pending.is_empty());
    }
}
