//! End-to-end: a real socket / named pipe, a real client, the M1 acceptance checks.

use kesher_rpc::{connect_stream, Client, Listener, Router};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::time::{Duration, Instant};

fn endpoint(tag: &str) -> String {
    let id = std::process::id();
    #[cfg(windows)]
    {
        format!(r"\\.\pipe\kesher-rpc-test-{tag}-{id}")
    }
    #[cfg(unix)]
    {
        std::env::temp_dir().join(format!("kesher-rpc-test-{tag}-{id}.sock")).to_string_lossy().into_owned()
    }
}

fn start(tag: &str) -> (String, kesher_rpc::StopHandle, std::thread::JoinHandle<std::io::Result<()>>) {
    let ep = endpoint(tag);
    let router = Router::new().method("ping", |_| Ok(json!("pong"))).method("echo", Ok);
    let listener = Listener::bind(&ep, router).expect("bind");
    let stop = listener.stop_handle();
    let server = std::thread::spawn(move || listener.run());
    (ep, stop, server)
}

#[test]
fn calls_over_the_local_transport() {
    let (ep, stop, server) = start("calls");
    let mut c = Client::connect(&ep).unwrap();
    assert_eq!(c.call("ping", Value::Null).unwrap().unwrap(), json!("pong"));
    assert_eq!(c.call("echo", json!({"a": [1, "ב"]})).unwrap().unwrap(), json!({"a": [1, "ב"]}));
    assert_eq!(c.call("missing", Value::Null).unwrap().unwrap_err().code, -32601);

    // A second client at the same time, and raw framing (notification then a request).
    let mut raw = BufReader::new(connect_stream(&ep).unwrap());
    raw.get_mut().write_all(b"{\"jsonrpc\":\"2.0\",\"method\":\"ping\"}\n{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"ping\"}\n").unwrap();
    let mut line = String::new();
    raw.read_line(&mut line).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&line).unwrap()["id"], 7);

    drop(c);
    stop.stop();
    server.join().unwrap().unwrap();
}

#[test]
fn second_server_on_the_same_endpoint_is_refused() {
    let (ep, stop, server) = start("twice");
    assert!(Listener::bind(&ep, Router::new()).is_err());
    stop.stop();
    server.join().unwrap().unwrap();
}

/// M1 acceptance: a local call takes under 0.3 ms. The median is checked (p50), so one slow scheduler tick on a
/// busy CI machine does not fail the run; debug builds are measured too, so the release build has headroom.
#[test]
fn round_trip_latency_under_300_microseconds() {
    let (ep, stop, server) = start("latency");
    let mut c = Client::connect(&ep).unwrap();
    for _ in 0..200 {
        c.call("ping", Value::Null).unwrap().unwrap();
    }
    let mut times: Vec<Duration> = (0..2000)
        .map(|_| {
            let t = Instant::now();
            c.call("ping", Value::Null).unwrap().unwrap();
            t.elapsed()
        })
        .collect();
    times.sort();
    let p50 = times[times.len() / 2];
    eprintln!("p50 = {:?}, p99 = {:?}", p50, times[times.len() * 99 / 100]);
    assert!(p50 < Duration::from_micros(300), "p50 round trip {p50:?} is not under 0.3 ms");
    drop(c);
    stop.stop();
    server.join().unwrap().unwrap();
}

/// M1 acceptance: no TCP port. The crate has no network code at all, so it cannot open a listening port.
#[test]
fn no_tcp_code_in_the_crate() {
    for (name, src) in [
        ("lib.rs", include_str!("../src/lib.rs")),
        ("protocol.rs", include_str!("../src/protocol.rs")),
        ("transport.rs", include_str!("../src/transport.rs")),
        ("main.rs", include_str!("../../kesher-core/src/main.rs")),
    ] {
        for banned in ["std::net", "TcpListener", "TcpStream", "UdpSocket"] {
            assert!(!src.contains(banned), "{name} uses {banned}");
        }
    }
}
