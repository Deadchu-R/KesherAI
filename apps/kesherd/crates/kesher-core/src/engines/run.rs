//! Running an engine's program (K130, K131): both outputs read as they come, a time limit and a stop flag. Never
//! through a shell.

use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

/// How a program ended.
#[derive(Debug, Default)]
pub struct Ended {
    /// Its exit code; `None` when it was stopped.
    pub code: Option<i32>,
    /// What it wrote to its standard output.
    pub stdout: String,
    /// What it wrote to its error output.
    pub stderr: String,
}

/// Runs `command`, giving each piece of output to `on` as it arrives. An error only when it cannot start.
pub fn run(command: &mut Command, limit: Option<Duration>, stop: &AtomicBool, on: &mut dyn FnMut(&str)) -> Result<Ended, String> {
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    let (send, receive) = mpsc::channel::<(bool, Vec<u8>)>();
    let pipes: [(bool, Option<Box<dyn Read + Send>>); 2] = [(false, child.stdout.take().map(|p| Box::new(p) as _)), (true, child.stderr.take().map(|p| Box::new(p) as _))];
    for (errors, pipe) in pipes {
        let send = send.clone();
        let Some(mut pipe) = pipe else { continue };
        thread::spawn(move || {
            let mut chunk = [0u8; 4096];
            while let Ok(n @ 1..) = pipe.read(&mut chunk) {
                if send.send((errors, chunk[..n].to_vec())).is_err() {
                    break;
                }
            }
        });
    }
    drop(send);
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let started = Instant::now();
    let mut killed = false;
    loop {
        match receive.recv_timeout(Duration::from_millis(20)) {
            Ok((errors, chunk)) => {
                on(&String::from_utf8_lossy(&chunk));
                if errors { &mut err } else { &mut out }.extend(chunk);
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if !killed && (stop.load(Ordering::SeqCst) || limit.is_some_and(|l| started.elapsed() > l)) {
            killed = true;
            let _ = child.kill();
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let text = |b: Vec<u8>| String::from_utf8_lossy(&b).into_owned();
    Ok(Ended { code: status.code().filter(|_| !killed), stdout: text(out), stderr: text(err) })
}
