//! kesherd: KesherAI's headless core daemon.
//!
//! No window and no UI: it keeps the state (SQLite WAL + FTS5 + HNSW), loads models just in time and unloads them
//! after their TTL, and answers HTTP on 127.0.0.1 only. The Electron app, the web page and the phone bridge stay
//! clients. See apps/kesherd/README.md.
//!
//! kesherd [--port N] [--data DIR] [--models DIR] [--ttl SECONDS] [--sweep SECONDS]
//! (env: KESHERD_PORT, KESHERD_DATA, KESHERD_MODELS, KESHERD_TTL)

mod hnsw;
mod http;
mod store;
mod ttl;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

struct Config {
    port: u16,
    data: PathBuf,
    models: PathBuf,
    ttl: Duration,
    sweep: Duration,
}

fn default_data() -> PathBuf {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
    home.join(".kesherai").join("kesherd")
}

fn parse(args: &[String]) -> Result<Config, String> {
    let env = |k: &str| std::env::var(k).ok();
    let mut port = env("KESHERD_PORT").unwrap_or_else(|| "7420".into());
    let mut data = env("KESHERD_DATA");
    let mut models = env("KESHERD_MODELS");
    let mut ttl = env("KESHERD_TTL").unwrap_or_else(|| "300".into());
    let mut sweep = "15".to_string();
    let mut it = args.iter();
    while let Some(a) = it.next() {
        let mut val = || it.next().cloned().ok_or(format!("{a} needs a value"));
        match a.as_str() {
            "--port" => port = val()?,
            "--data" => data = Some(val()?),
            "--models" => models = Some(val()?),
            "--ttl" => ttl = val()?,
            "--sweep" => sweep = val()?,
            "--help" | "-h" => return Err("usage: kesherd [--port N] [--data DIR] [--models DIR] [--ttl SECONDS] [--sweep SECONDS]".into()),
            other => return Err(format!("unknown option {other}")),
        }
    }
    let data = data.map(PathBuf::from).unwrap_or_else(default_data);
    let secs = |s: &str, what: &str| s.parse::<u64>().map(Duration::from_secs).map_err(|_| format!("{what} must be whole seconds"));
    Ok(Config {
        port: port.parse().map_err(|_| "port must be a number".to_string())?,
        models: models.map(PathBuf::from).unwrap_or_else(|| data.join("models")),
        data,
        ttl: secs(&ttl, "--ttl")?,
        sweep: secs(&sweep, "--sweep")?.max(Duration::from_secs(1)),
    })
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cfg = match parse(&args) {
        Ok(c) => c,
        Err(msg) => {
            eprintln!("kesherd: {msg}");
            std::process::exit(2);
        }
    };
    if let Err(err) = std::fs::create_dir_all(&cfg.data) {
        eprintln!("kesherd: cannot create {}: {err}", cfg.data.display());
        std::process::exit(1);
    }
    let store = match store::Store::open(&cfg.data.join("kesher.db")) {
        Ok(s) => s,
        Err(err) => {
            eprintln!("kesherd: cannot open the state: {err}");
            std::process::exit(1);
        }
    };
    if store.journal_mode() != "wal" {
        eprintln!("kesherd: warning: the state is in {} mode, not WAL", store.journal_mode());
    }
    let pool = Arc::new(ttl::Pool::new(Box::new(ttl::FileLoader { dir: cfg.models.clone() }), cfg.ttl));
    ttl::spawn_reaper(pool.clone(), cfg.sweep);
    let app = Arc::new(http::App { store: Mutex::new(store), pool, started: Instant::now() });
    eprintln!("kesherd: state {} (WAL), models {} (TTL {}s)", cfg.data.display(), cfg.models.display(), cfg.ttl.as_secs());
    if let Err(err) = http::serve(app, cfg.port) {
        eprintln!("kesherd: cannot listen on 127.0.0.1:{}: {err}", cfg.port);
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn options_override_the_defaults() {
        let a: Vec<String> = ["--port", "7500", "--ttl", "0", "--data", "d"].iter().map(|s| s.to_string()).collect();
        let c = parse(&a).unwrap();
        assert_eq!((c.port, c.ttl, c.models), (7500, Duration::ZERO, PathBuf::from("d").join("models")));
        assert!(parse(&["--port".to_string()]).is_err());
        assert!(parse(&["--nope".to_string()]).is_err());
    }
}
