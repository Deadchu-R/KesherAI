//! `kesherd`: KesherAI's local service, first slice (docs/KESHERD.md).
//!
//! ```text
//! KESHERD_TOKEN=<secret> kesherd [--port 7429] [--host 127.0.0.1] [--heartbeat-secs 15] [--supervise <program> [args…]]
//! kesherd --print-spec | --version | --help
//! ```
//! Exit codes: 0 done, 2 bad arguments or no token, 3 the address could not be bound.

use std::net::TcpListener;
use std::process::ExitCode;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

use kesher_core::launcher::{supervise, CommandSpawner, LauncherStatus, Policy, SystemClock};
use kesher_core::{parse_args, read_token, serve_with, Command, ServiceStatus, NAME, PORT_ENV, RPC, SPEC, TOKEN_ENV, USAGE, VERSION};

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let env_port = std::env::var(PORT_ENV).ok();
    let config = match parse_args(&args, env_port.as_deref()) {
        Ok(Command::Serve(c)) => c,
        Ok(Command::PrintSpec) => {
            print!("{SPEC}");
            return ExitCode::SUCCESS;
        }
        Ok(Command::Version) => {
            println!("{NAME} {VERSION} (rpc {RPC})");
            return ExitCode::SUCCESS;
        }
        Ok(Command::Help) => {
            println!("{USAGE}");
            return ExitCode::SUCCESS;
        }
        Err(e) => {
            eprintln!("{NAME}: {e}\n{USAGE}");
            return ExitCode::from(2);
        }
    };
    let token = match read_token(std::env::var(TOKEN_ENV).ok()) {
        Ok(t) => t,
        Err(e) => {
            eprintln!("{NAME}: {e}");
            return ExitCode::from(2);
        }
    };
    let listener = match TcpListener::bind(config.addr) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("{NAME}: cannot listen on {}: {e}", config.addr);
            return ExitCode::from(3);
        }
    };
    println!("{NAME} {VERSION} (rpc {RPC}) listening on http://{}", config.addr);
    let launcher = Arc::new(LauncherStatus::default());
    if let Some(mut line) = config.supervise {
        // The program and its arguments come from the command line only, never from a request.
        let program = line.remove(0);
        println!("{NAME}: supervising {program}");
        let (status, mut spawner) = (Arc::clone(&launcher), CommandSpawner { program, args: line, env: Vec::new() });
        std::thread::spawn(move || {
            let reason = supervise(&mut spawner, &SystemClock::new(), &Policy::default(), &status, &AtomicBool::new(false));
            eprintln!("{NAME}: the supervised program stopped: {reason:?}");
        });
    }
    serve_with(listener, Arc::from(token), Duration::from_secs(config.heartbeat_secs), Arc::new(ServiceStatus::new(launcher)));
    ExitCode::SUCCESS
}
