//! `GET /v1/socket`: the WebSocket, `hello` and heartbeats out, calls in. `watch` with a run's number
//! ([`crate::runs`]) sends a `run` event at once and at every change, until the run has ended.

use std::io::{ErrorKind, Read, Write};
use std::net::TcpStream;
use std::time::{Duration, Instant};

use crate::json::Value;
use crate::protocol::{heartbeat_json, hello_json, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::runs::{Run, State, RUNS};
use crate::server::{close_socket, now_ms, ServiceStatus};
use crate::websocket::{
    event_json, parse_call, pong_frame, pong_json, refused_json, text_frame, upgrade, upgrade_response, Decoder, Incoming, CLOSE_POLICY,
};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/socket", accept);

fn accept(req: &Request) -> Reply {
    match upgrade(req) {
        Ok(accept) => Reply::stream(move |stream, heartbeat, status| {
            if stream.write_all(upgrade_response(&accept).as_bytes()).is_ok() {
                let _ = serve_socket(stream, heartbeat, status);
            }
        }),
        Err((code, message)) => error_json(code, message),
    }
}

/// The most runs one socket watches at once.
const MAX_WATCHES: usize = 8;
/// How often a watched run is looked at.
const WATCH_EVERY: Duration = Duration::from_millis(200);

/// One watched run: the call's number and what was last sent.
struct Watch {
    id: u64,
    seen: Run,
}

/// The `run` event of one watch.
fn run_event(id: u64, run: &Run) -> String {
    let data = Value::Obj(vec![
        ("id".into(), Value::number(id as f64)),
        ("run".into(), Value::number(run.id as f64)),
        ("state".into(), Value::text(run.state.as_str())),
        ("folders".into(), Value::number(run.progress.folders as f64)),
        ("bytes".into(), Value::number(run.progress.bytes as f64)),
    ]);
    event_json("run", &data.write())
}

/// The answer to one text message on `/v1/socket`, or the code to close with when it is not a call.
fn answer(text: &str, status: &ServiceStatus, watches: &mut Vec<Watch>) -> Result<String, u16> {
    let call = parse_call(text).ok_or(CLOSE_POLICY)?;
    let refused = |why| event_json("refused", &refused_json(call.id, why));
    // Only `watch` takes a run.
    if call.name != "watch" && call.run.is_some() {
        return Err(CLOSE_POLICY);
    }
    Ok(match call.name.as_str() {
        "ping" => event_json("pong", &pong_json(call.id)),
        "status" => event_json("status-reply", &status.reply_json(call.id)),
        "watch" => match call.run.and_then(|n| RUNS.follow(n, Duration::ZERO)) {
            None => refused("no such run"),
            Some(run) if run.state != State::Running => run_event(call.id, &run),
            Some(_) if watches.len() >= MAX_WATCHES => refused("too many watches"),
            Some(run) => {
                let event = run_event(call.id, &run);
                watches.push(Watch { id: call.id, seen: run });
                event
            }
        },
        _ => refused("no such call"),
    })
}

/// The events of the watched runs that changed since last sent; an ended (or forgotten) run is watched no more.
fn changes(watches: &mut Vec<Watch>) -> Vec<String> {
    let mut events = Vec::new();
    watches.retain_mut(|watch| {
        let Some(run) = RUNS.follow(watch.seen.id, Duration::ZERO) else { return false };
        if run != watch.seen {
            events.push(run_event(watch.id, &run));
            watch.seen = run;
        }
        watch.seen.state == State::Running
    });
    events
}

/// Runs `/v1/socket` after the upgrade: `hello`, then heartbeats and answers to calls, until either side closes. One
/// thread does both directions: it waits for the client's bytes, at most until the next heartbeat.
fn serve_socket(stream: &mut TcpStream, heartbeat: Duration, status: &ServiceStatus) -> std::io::Result<()> {
    stream.write_all(&text_frame(&event_json("hello", &hello_json())))?;
    let mut decoder = Decoder::default();
    let mut chunk = [0u8; 1024];
    let mut seq = 0u64;
    let mut next_beat = Instant::now() + heartbeat;
    let mut watches = Vec::new();
    loop {
        for event in changes(&mut watches) {
            stream.write_all(&text_frame(&event))?;
        }
        let wait = next_beat.saturating_duration_since(Instant::now());
        if wait.is_zero() {
            seq += 1;
            stream.write_all(&text_frame(&event_json("heartbeat", &heartbeat_json(seq, now_ms()))))?;
            next_beat = Instant::now() + heartbeat;
            continue;
        }
        // Under a millisecond some systems round the timeout down to "none".
        let wait = if watches.is_empty() { wait } else { wait.min(WATCH_EVERY) };
        stream.set_read_timeout(Some(wait.max(Duration::from_millis(1))))?;
        match stream.read(&mut chunk) {
            Ok(0) => return Ok(()),
            Ok(n) => decoder.push(&chunk[..n]),
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted) => continue,
            Err(e) => return Err(e),
        }
        loop {
            let reply = match decoder.next_message() {
                Ok(None) => break,
                Ok(Some(Incoming::Ping(payload))) => pong_frame(&payload),
                Ok(Some(Incoming::Close(code))) => return close_socket(stream, code),
                Ok(Some(Incoming::Text(text))) => match answer(&text, status, &mut watches) {
                    Ok(message) => text_frame(&message),
                    Err(code) => return close_socket(stream, Some(code)),
                },
                Err(code) => return close_socket(stream, Some(code)),
            };
            stream.write_all(&reply)?;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn a_watched_run_is_told_at_every_change_until_its_end() {
        let (go, waiting) = mpsc::channel::<()>();
        let run = RUNS.start("test", move |control| {
            waiting.recv().ok()?;
            control.progress(crate::runs::Progress { folders: 3, bytes: 9, step: "" });
            waiting.recv().ok().map(|()| Value::Null)
        });
        let run = run.expect("a free place");
        let mut watches = vec![Watch { id: 4, seen: RUNS.follow(run, Duration::ZERO).unwrap() }];
        assert!(changes(&mut watches).is_empty());
        go.send(()).unwrap();
        let said = |watches: &mut Vec<Watch>| loop {
            let events = changes(watches);
            if !events.is_empty() {
                break events.concat();
            }
            std::thread::sleep(Duration::from_millis(1));
        };
        let expected = |state| format!(r#"{{"event":"run","data":{{"id":4,"run":{run},"state":"{state}","folders":3,"bytes":9}}}}"#);
        assert_eq!(said(&mut watches), expected("running"));
        go.send(()).unwrap();
        assert_eq!(said(&mut watches), expected("done"));
        assert!(watches.is_empty());
    }
}
