//! Running an engine's program with no window: never through a shell, without kesherd's token, stopped with what it
//! started when it takes too long or the run is cancelled. The caller picks the program; a request never does.

use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use super::godot::Ran;

/// The end of each output that is kept.
const KEPT: usize = 4 * 1024 * 1024;
/// How long output is still read after the program ended: a program it left behind may hold the pipe open.
const GRACE: Duration = Duration::from_secs(2);

/// What to start.
#[derive(Debug)]
pub struct Spawn<'a> {
    /// The program's full path.
    pub program: &'a Path,
    /// Its arguments.
    pub args: &'a [String],
    /// Variables added to this process's own.
    pub env: &'a [(&'a str, String)],
    /// The time limit in milliseconds.
    pub limit_ms: u64,
    /// Below normal priority (Windows), so a headless editor cannot starve the app.
    pub low_priority: bool,
}

fn kill(child: &mut Child) {
    #[cfg(windows)]
    kesher_core::pty::kill_tree(child.id());
    let _ = child.kill();
}

/// Runs the program to its end: the exit code (1 when it has none, or did not start), its output then its errors,
/// trimmed, and whether it ran out of time.
pub fn run(spawn: &Spawn<'_>, cancelled: &dyn Fn() -> bool) -> Ran {
    let mut command = Command::new(spawn.program);
    command.args(spawn.args).env_remove("KESHERD_TOKEN").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    command.envs(spawn.env.iter().map(|(k, v)| (*k, v)));
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW, and BELOW_NORMAL_PRIORITY_CLASS when asked.
        let flags = 0x0800_0000 | if spawn.low_priority { 0x0000_4000 } else { 0 };
        std::os::windows::process::CommandExt::creation_flags(&mut command, flags);
    }
    #[cfg(not(windows))]
    let _ = spawn.low_priority;
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(e) => return Ran { code: 1, out: e.to_string(), timed_out: false },
    };
    let (send, receive) = mpsc::sync_channel::<(usize, Vec<u8>)>(16);
    let pipes: [Option<Box<dyn Read + Send>>; 2] = [child.stdout.take().map(|p| Box::new(p) as _), child.stderr.take().map(|p| Box::new(p) as _)];
    for (which, pipe) in pipes.into_iter().enumerate() {
        let send = send.clone();
        let Some(mut pipe) = pipe else { continue };
        thread::spawn(move || {
            let mut chunk = [0u8; 16 * 1024];
            while let Ok(n @ 1..) = pipe.read(&mut chunk) {
                if send.send((which, chunk[..n].to_vec())).is_err() {
                    break;
                }
            }
        });
    }
    drop(send);
    let started = Instant::now();
    let mut ended: Option<Instant> = None;
    let mut timed_out = false;
    let mut outputs = [Vec::new(), Vec::new()];
    loop {
        match receive.recv_timeout(Duration::from_millis(50)) {
            Ok((which, chunk)) => {
                let kept: &mut Vec<u8> = &mut outputs[which];
                kept.extend(chunk);
                if kept.len() > 2 * KEPT {
                    kept.drain(..kept.len() - KEPT);
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if ended.is_none() && child.try_wait().ok().flatten().is_some() {
            ended = Some(Instant::now());
        }
        if ended.is_some_and(|at| at.elapsed() > GRACE) {
            break;
        }
        if ended.is_none() && (cancelled() || started.elapsed() > Duration::from_millis(spawn.limit_ms)) {
            timed_out = true;
            kill(&mut child);
            break;
        }
    }
    drop(receive);
    let code = child.wait().ok().and_then(|s| s.code()).filter(|_| !timed_out).unwrap_or(1);
    let [out, err] = outputs.map(|bytes| String::from_utf8_lossy(&bytes[bytes.len().saturating_sub(KEPT)..]).into_owned());
    Ran { code, out: format!("{out}\n{err}").trim().to_string(), timed_out }
}
