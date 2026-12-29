//! A conversation's terminal, running ([`crate::terminal`] decides it; MC4.2): the user's shell in a pseudo-terminal, or
//! over pipes when there is none, carried over an upgraded WebSocket as `routes/terminal.ts` does: the page sends JSON
//! text messages and receives the shell's output as plain text. One connection is one shell; it and what it started are
//! killed when the shell ends or the page leaves. No endpoint: the server's sign-in and origin checks come first.

use std::io::{ErrorKind, Read, Write};
use std::net::TcpStream;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender, TryRecvError};
use std::thread;
use std::time::{Duration, Instant};

use crate::protocol::TOKEN_ENV;
use crate::pty::{self, PtyRequest, PtySession};
use crate::server::close_socket;
use crate::terminal::{client_message, exited, pipe_input, Plan, Terminal, COMMAND_DELAY, SIMPLE_TERMINAL, SIZE};
use crate::websocket::{pong_frame, text_frame, Decoder, Incoming, CLOSE_POLICY};

/// The largest message of the page: a paste.
const MAX_PASTE: usize = 1024 * 1024;
/// The output chunks and input messages kept for a side that does not read.
const QUEUED: usize = 64;
const CHUNK: usize = 4096;

/// A shell that runs. Dropping it kills what is left of it.
pub trait Session: Terminal {
    /// The next piece of output, if one is waiting; disconnected once there will be no more.
    fn output(&mut self) -> Result<Vec<u8>, TryRecvError>;
    /// The exit code once the shell ended.
    fn exit_code(&mut self) -> Option<i64>;
    /// Ends what still holds the output open after the shell ended.
    fn close_output(&mut self);
    /// Typed text was dropped because the shell does not read: the connection is closed.
    fn lost_input(&self) -> bool;
}

struct InPty {
    session: PtySession,
    lost: bool,
}

impl Terminal for InPty {
    fn write(&mut self, data: &str) {
        self.lost |= !self.session.send(data.as_bytes().to_vec());
    }
    fn resize(&mut self, cols: u16, rows: u16) {
        self.session.resize(cols, rows);
    }
}

impl Session for InPty {
    fn output(&mut self) -> Result<Vec<u8>, TryRecvError> {
        self.session.next_output()
    }
    fn exit_code(&mut self) -> Option<i64> {
        self.session.exit_code().map(i64::from)
    }
    fn close_output(&mut self) {
        self.session.close_terminal();
    }
    fn lost_input(&self) -> bool {
        self.lost
    }
}

struct OverPipes {
    child: Child,
    input: SyncSender<String>,
    output: Receiver<Vec<u8>>,
    lost: bool,
    /// Killed once: after that the process id may belong to another program.
    killed: bool,
}

impl OverPipes {
    fn kill(&mut self) {
        if !self.killed {
            self.killed = true;
            pty::kill_tree(self.child.id());
        }
    }
}

impl Terminal for OverPipes {
    fn write(&mut self, data: &str) {
        self.lost |= self.input.try_send(pipe_input(data)).is_err();
    }
    fn resize(&mut self, _cols: u16, _rows: u16) {}
}

impl Session for OverPipes {
    fn output(&mut self) -> Result<Vec<u8>, TryRecvError> {
        self.output.try_recv()
    }
    fn exit_code(&mut self) -> Option<i64> {
        let status = self.child.try_wait().ok().flatten()?;
        // What it left running ends with it, as in the pseudo-terminal.
        self.kill();
        Some(status.code().map_or(0, i64::from))
    }
    fn close_output(&mut self) {
        self.kill();
    }
    fn lost_input(&self) -> bool {
        self.lost
    }
}

impl Drop for OverPipes {
    fn drop(&mut self) {
        self.kill();
        let _ = self.child.kill();
        let _ = self.child.wait();
        pty::untrack(self.child.id());
    }
}

/// Closes the connection. A page that is slow to answer the close (or gone) is no error: the session is over.
fn close(stream: &mut TcpStream, code: Option<u16>) -> std::io::Result<()> {
    let _ = close_socket(stream, code);
    Ok(())
}

const NO_SHELL: &str = "The shell could not be started.";

/// Starts the plan's shell in a pseudo-terminal.
///
/// # Errors
/// There is no pseudo-terminal here, or the shell did not start in one.
pub fn in_pty(plan: &Plan) -> Result<Box<dyn Session>, &'static str> {
    let (cols, rows) = SIZE;
    let request = PtyRequest { program: plan.shell.clone(), args: plan.args.clone(), cwd: plan.cwd.clone(), cols, rows };
    Ok(Box::new(InPty { session: PtySession::spawn_with(&request, &plan.env)?, lost: false }))
}

/// Starts the plan's shell over pipes (as the app does, without the plan's variables).
///
/// # Errors
/// The shell did not start.
pub fn over_pipes(plan: &Plan) -> Result<Box<dyn Session>, &'static str> {
    let mut command = Command::new(&plan.shell);
    command.args(&plan.pipe_args).current_dir(&plan.cwd).env_remove(TOKEN_ENV).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    // No console window.
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
    let mut child = command.spawn().map_err(|_| NO_SHELL)?;
    pty::track(child.id());
    let (to_page, output) = sync_channel::<Vec<u8>>(QUEUED);
    let pipes: [Option<Box<dyn Read + Send>>; 2] = [child.stdout.take().map(|p| Box::new(p) as _), child.stderr.take().map(|p| Box::new(p) as _)];
    for mut pipe in pipes.into_iter().flatten() {
        let to_page = to_page.clone();
        thread::spawn(move || {
            let mut chunk = [0u8; CHUNK];
            while let Ok(n @ 1..) = pipe.read(&mut chunk) {
                if to_page.send(chunk[..n].to_vec()).is_err() {
                    break;
                }
            }
        });
    }
    let (input, typed) = sync_channel::<String>(QUEUED);
    if let Some(mut stdin) = child.stdin.take() {
        thread::spawn(move || {
            for text in typed {
                if stdin.write_all(text.as_bytes()).and_then(|()| stdin.flush()).is_err() {
                    break;
                }
            }
        });
    }
    Ok(Box::new(OverPipes { child, input, output, lost: false, killed: false }))
}

/// The terminal route after the upgrade: `planned` is [`crate::terminal::plan`]'s answer. Returns when the session is
/// over; the caller then drops the connection.
///
/// # Errors
/// The connection broke.
pub fn serve(stream: &mut TcpStream, planned: Result<Plan, &str>) -> std::io::Result<()> {
    let say = |stream: &mut TcpStream, text: &str| stream.write_all(&text_frame(text));
    let plan = match planned {
        Ok(plan) => plan,
        Err(said) => {
            say(stream, said)?;
            return close(stream, None);
        }
    };
    let (mut session, simple) = match in_pty(&plan) {
        Ok(session) => (session, false),
        Err(_) => match over_pipes(&plan) {
            Ok(session) => (session, true),
            Err(why) => {
                say(stream, &format!("\r\n{why}\r\n"))?;
                return close(stream, None);
            }
        },
    };
    if simple {
        say(stream, SIMPLE_TERMINAL)?;
    }
    carry(stream, session.as_mut(), plan.command.as_deref())
}

/// Carries a running session: types `command` after [`COMMAND_DELAY`], moves text both ways and says how it ended.
///
/// # Errors
/// The connection broke.
pub fn carry(stream: &mut TcpStream, session: &mut dyn Session, command: Option<&str>) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_millis(10)))?;
    let mut decoder = Decoder::with_max(MAX_PASTE);
    let mut chunk = [0u8; 4096];
    let mut pending = Vec::new();
    let mut ended: Option<(i64, Instant)> = None;
    let mut type_at = command.map(|_| Instant::now() + COMMAND_DELAY);
    loop {
        if type_at.is_some_and(|at| Instant::now() >= at) {
            type_at = None;
            if let Some(command) = command {
                session.write(&format!("{command}\r"));
            }
        }
        let mut drained = false;
        for _ in 0..QUEUED {
            match session.output() {
                Ok(bytes) => {
                    pending.extend_from_slice(&bytes);
                    let text = pty::take_text(&mut pending);
                    if !text.is_empty() {
                        stream.write_all(&text_frame(&text))?;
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
            // What it started may hold the output open: a moment for the last of it, then close.
            if !drained && at.elapsed() > Duration::from_millis(200) {
                session.close_output();
            }
            if drained || at.elapsed() > Duration::from_millis(1500) {
                stream.write_all(&text_frame(&exited(i32::try_from(code).unwrap_or(-1))))?;
                return close(stream, None);
            }
        } else {
            ended = session.exit_code().map(|code| (code, Instant::now()));
        }
        match stream.read(&mut chunk) {
            Ok(0) => return Ok(()),
            Ok(n) => decoder.push(&chunk[..n]),
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted) => {}
            Err(e) => return Err(e),
        }
        loop {
            match decoder.next_message() {
                Ok(None) => break,
                Ok(Some(Incoming::Ping(payload))) => stream.write_all(&pong_frame(&payload))?,
                Ok(Some(Incoming::Close(code))) => return close(stream, code),
                Ok(Some(Incoming::Text(text))) => {
                    if ended.is_none() {
                        client_message(session, &text);
                        if session.lost_input() {
                            return close(stream, Some(CLOSE_POLICY));
                        }
                    }
                }
                Err(code) => return close(stream, Some(code)),
            }
        }
    }
}
