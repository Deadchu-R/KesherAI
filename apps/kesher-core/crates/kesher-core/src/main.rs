//! kesher-core: the KesherAI core process (Rust migration, research 16, M1).
//!
//! Usage:
//!   kesher-core [--endpoint <socket path | \\.\pipe\name>]   serve JSON-RPC 2.0 until `core.shutdown`
//!   kesher-core bench [--calls N]                            in-process round-trip latency (p50/p99)
//!
//! Methods: `core.ping` → "pong", `core.version`, `core.echo` (returns its params), `core.shutdown`.

use kesher_rpc::{default_endpoint, Client, Listener, Router, StopHandle};
use serde_json::{json, Value};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

/// The protocol version the Node side checks before it talks to the core.
const PROTOCOL: u32 = 1;

fn router(stop: Arc<OnceLock<StopHandle>>) -> Router {
    Router::new()
        .method("core.ping", |_| Ok(json!("pong")))
        .method("core.version", |_| {
            Ok(json!({ "name": "kesher-core", "version": env!("CARGO_PKG_VERSION"), "protocol": PROTOCOL }))
        })
        .method("core.echo", Ok)
        .method("core.shutdown", move |_| {
            if let Some(h) = stop.get().cloned() {
                // Stop after this reply is written.
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(20));
                    h.stop();
                });
            }
            Ok(Value::Bool(true))
        })
}

fn arg_value(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned()
}

fn bind(endpoint: &str) -> std::io::Result<Listener> {
    let stop = Arc::new(OnceLock::new());
    let listener = Listener::bind(endpoint, router(stop.clone()))?;
    let _ = stop.set(listener.stop_handle());
    Ok(listener)
}

fn serve(endpoint: &str) -> std::io::Result<()> {
    let listener = bind(endpoint)?;
    eprintln!("kesher-core {} listening on {}", env!("CARGO_PKG_VERSION"), listener.endpoint());
    listener.run()
}

fn bench(calls: usize) -> std::io::Result<()> {
    let endpoint = bench_endpoint();
    let listener = bind(&endpoint)?;
    let stop = listener.stop_handle();
    let server = std::thread::spawn(move || listener.run());
    let mut client = Client::connect(&endpoint)?;
    for _ in 0..200 {
        client.call("core.ping", Value::Null)?.expect("ping"); // warm up
    }
    let mut times: Vec<Duration> = Vec::with_capacity(calls);
    for _ in 0..calls {
        let t = Instant::now();
        client.call("core.ping", Value::Null)?.expect("ping");
        times.push(t.elapsed());
    }
    drop(client);
    stop.stop();
    let _ = server.join();
    times.sort();
    let pct = |p: f64| times[((times.len() as f64 - 1.0) * p) as usize].as_secs_f64() * 1e6;
    println!("calls={} p50={:.1}us p99={:.1}us max={:.1}us", calls, pct(0.5), pct(0.99), pct(1.0));
    Ok(())
}

fn bench_endpoint() -> String {
    let id = std::process::id();
    #[cfg(windows)]
    {
        format!(r"\\.\pipe\kesher-core-bench-{id}")
    }
    #[cfg(unix)]
    {
        std::env::temp_dir().join(format!("kesher-core-bench-{id}.sock")).to_string_lossy().into_owned()
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = if args.first().map(String::as_str) == Some("bench") {
        let calls = arg_value(&args, "--calls").and_then(|n| n.parse().ok()).unwrap_or(10_000).max(1);
        bench(calls)
    } else {
        serve(&arg_value(&args, "--endpoint").unwrap_or_else(default_endpoint))
    };
    if let Err(e) = result {
        eprintln!("kesher-core: {e}");
        std::process::exit(1);
    }
}
