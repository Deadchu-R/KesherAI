//! The command line: what to run, where, and how often the event stream beats.

use std::ffi::OsString;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;

use crate::auth::check_bind;
use crate::protocol::{DATA_DIR_ENV, DEFAULT_HEARTBEAT_SECS, DEFAULT_PORT, PORT_ENV};

/// What the command line asks for.
#[derive(Debug, PartialEq)]
pub enum Command {
    /// Run the service.
    Serve(Config),
    /// Print the RPC contract and exit.
    PrintSpec,
    /// Print the version and exit.
    Version,
    /// Print the usage and exit.
    Help,
}

/// Where and how the service runs.
#[derive(Debug, PartialEq, Clone)]
pub struct Config {
    /// The loopback address and port to bind.
    pub addr: SocketAddr,
    /// Seconds between heartbeats on `/v1/events`.
    pub heartbeat_secs: u64,
    /// `--supervise <program> [args…]`: a program the launcher runs and restarts (its path and arguments). It comes
    /// only from the command line, never from the network.
    pub supervise: Option<Vec<String>>,
    /// The folder for the saved state (`--data-dir`, or [`Config::data_dir_or`] with the environment's). `None`:
    /// nothing is saved. Like `supervise`, never from the network.
    pub data_dir: Option<PathBuf>,
    /// `--allow-pty`: `/v1/pty` may run programs. Off without it.
    pub allow_pty: bool,
    /// `--task-engine`: the task engine is seated (`tasks::engine::seat_app_engine`). Off without it.
    pub task_engine: bool,
    /// `--web-dir <full path>`: the built web files served under `/web/` (none without it). Never from the network.
    pub web_dir: Option<PathBuf>,
    /// `--detach-dir <full path>`: the background mode ([`crate::detach`]); the key is read from this folder.
    pub detach_dir: Option<PathBuf>,
    /// `--build <hex>`: which program file this is, as the app that started it named it (background mode only).
    pub build: String,
}

impl Config {
    /// The data directory: `--data-dir`, else the `KESHERD_DATA_DIR` value (an empty one counts as not set).
    pub fn data_dir_or(&self, env_dir: Option<OsString>) -> Result<Option<PathBuf>, String> {
        match (&self.data_dir, env_dir.filter(|d| !d.is_empty())) {
            (Some(d), _) => Ok(Some(d.clone())),
            (None, Some(d)) => absolute_dir(d.into()).map(Some).map_err(|e| format!("{DATA_DIR_ENV}: {e}")),
            (None, None) => Ok(None),
        }
    }
}

/// The usage text.
pub const USAGE: &str = "kesherd [--port N] [--host 127.0.0.1] [--heartbeat-secs N] [--data-dir <folder>] [--allow-pty] [--task-engine] [--web-dir <folder>] [--detach-dir <folder> --build <hex>] [--supervise <program> [args…]] | --print-spec | --version | --help\n\
The token comes from KESHERD_TOKEN (required, at least 16 characters, never printed). The port: --port, else KESHERD_PORT, else 7429.\n\
--data-dir (else KESHERD_DATA_DIR) is a full path; the launcher's restart count is kept there. Without it nothing is saved.\n\
--allow-pty lets /v1/pty run any program a caller with the token names (off by default; docs/KESHERD.md).\n\
--task-engine seats the task engine; it still does nothing until the app's settings hand it the inbox (off by default).\n\
--web-dir is a full path to the built web files, served under /web/ to a caller with the token (off without it).\n\
--detach-dir is the background mode: the token is read from the key file in that folder (not from the environment), and kesherd keeps running until told to stop. Not with --allow-pty or --supervise.\n\
--supervise takes everything after it as the program and its arguments (put it last); the launcher restarts it after an error exit and /v1/status shows the restarts.";

fn parse_port(v: &str) -> Result<u16, String> {
    match v.trim().parse::<u16>() {
        Ok(p) if p > 0 => Ok(p),
        _ => Err(format!("not a port (1-65535): {v}")),
    }
}

/// A relative path would depend on where kesherd was started, so only a full path is taken.
fn absolute_dir(dir: PathBuf) -> Result<PathBuf, String> {
    if dir.is_absolute() {
        Ok(dir)
    } else {
        Err(format!("the data directory must be a full path: {}", dir.display()))
    }
}

/// Reads the command line (without the program name) and the `KESHERD_PORT` value.
pub fn parse_args(args: &[String], env_port: Option<&str>) -> Result<Command, String> {
    let mut port: Option<u16> = None;
    let mut host = IpAddr::V4(Ipv4Addr::LOCALHOST);
    let mut heartbeat_secs = DEFAULT_HEARTBEAT_SECS;
    let mut supervise: Option<Vec<String>> = None;
    let mut data_dir: Option<PathBuf> = None;
    let mut allow_pty = false;
    let mut task_engine = false;
    let mut web_dir: Option<PathBuf> = None;
    let mut detach_dir: Option<PathBuf> = None;
    let mut build = String::new();
    let mut it = args.iter();
    while let Some(a) = it.next() {
        let mut value = |name: &str| it.next().cloned().ok_or_else(|| format!("{name} needs a value"));
        match a.as_str() {
            "--print-spec" => return Ok(Command::PrintSpec),
            "--version" | "-V" => return Ok(Command::Version),
            "--help" | "-h" => return Ok(Command::Help),
            "--port" => port = Some(parse_port(&value("--port")?)?),
            "--host" => {
                let v = value("--host")?;
                let ip = if v == "localhost" { IpAddr::V4(Ipv4Addr::LOCALHOST) } else { v.parse::<IpAddr>().map_err(|_| format!("not an IP address: {v}"))? };
                check_bind(ip)?;
                host = ip;
            }
            "--heartbeat-secs" => {
                let v = value("--heartbeat-secs")?;
                heartbeat_secs = match v.parse::<u64>() {
                    Ok(n) if (1..=300).contains(&n) => n,
                    _ => return Err(format!("--heartbeat-secs takes 1-300: {v}")),
                };
            }
            "--data-dir" => data_dir = Some(absolute_dir(value("--data-dir")?.into())?),
            "--allow-pty" => allow_pty = true,
            "--task-engine" => task_engine = true,
            "--web-dir" => {
                let dir = PathBuf::from(value("--web-dir")?);
                if !dir.is_absolute() {
                    return Err(format!("the web folder must be a full path: {}", dir.display()));
                }
                web_dir = Some(dir);
            }
            "--detach-dir" => detach_dir = Some(absolute_dir(value("--detach-dir")?.into())?),
            "--build" => {
                build = value("--build")?;
                if build.is_empty() || build.len() > 64 || !build.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err("--build takes 1-64 hex characters".to_string());
                }
            }
            "--supervise" => {
                let rest: Vec<String> = it.by_ref().cloned().collect();
                if rest.first().is_none_or(|p| p.trim().is_empty()) {
                    return Err("--supervise needs a program".to_string());
                }
                supervise = Some(rest);
            }
            other => return Err(format!("unknown argument: {other}")),
        }
    }
    let port = match (port, env_port.filter(|p| !p.trim().is_empty())) {
        (Some(p), _) => p,
        (None, Some(p)) => parse_port(p).map_err(|e| format!("{PORT_ENV}: {e}"))?,
        (None, None) => DEFAULT_PORT,
    };
    // A background service that outlives the app never runs whatever a caller names.
    if detach_dir.is_some() && (allow_pty || supervise.is_some()) {
        return Err("--detach-dir does not go with --allow-pty or --supervise".to_string());
    }
    Ok(Command::Serve(Config { addr: SocketAddr::new(host, port), heartbeat_secs, supervise, data_dir, allow_pty, task_engine, web_dir, detach_dir, build }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn args_default_to_loopback_and_port() {
        let Command::Serve(c) = parse_args(&[], None).unwrap() else { panic!() };
        assert_eq!(c.addr, SocketAddr::from(([127, 0, 0, 1], DEFAULT_PORT)));
        assert_eq!(c.heartbeat_secs, DEFAULT_HEARTBEAT_SECS);
    }

    #[test]
    fn port_from_flag_then_env() {
        let Command::Serve(c) = parse_args(&args(&["--port", "8100"]), Some("8200")).unwrap() else { panic!() };
        assert_eq!(c.addr.port(), 8100);
        let Command::Serve(c) = parse_args(&[], Some("8200")).unwrap() else { panic!() };
        assert_eq!(c.addr.port(), 8200);
        assert!(parse_args(&args(&["--port", "0"]), None).is_err());
        assert!(parse_args(&args(&["--port", "x"]), None).is_err());
        assert!(parse_args(&[], Some("70000")).is_err());
    }

    #[test]
    fn refuses_non_loopback_bind() {
        for h in ["0.0.0.0", "192.168.1.5", "10.0.0.1", "::"] {
            let e = parse_args(&args(&["--host", h]), None).unwrap_err();
            assert!(e.contains("loopback"), "{h}: {e}");
        }
        assert!(check_bind("::1".parse().unwrap()).is_ok());
        let Command::Serve(c) = parse_args(&args(&["--host", "localhost"]), None).unwrap() else { panic!() };
        assert!(c.addr.ip().is_loopback());
    }

    #[test]
    fn supervise_takes_the_rest_of_the_line() {
        let Command::Serve(c) = parse_args(&args(&["--supervise", "prog", "--port", "9", "x"]), None).unwrap() else { panic!() };
        assert_eq!(c.supervise, Some(args(&["prog", "--port", "9", "x"])));
        assert_eq!(c.addr.port(), DEFAULT_PORT);
        let Command::Serve(c) = parse_args(&args(&["--port", "9", "--supervise", "prog"]), None).unwrap() else { panic!() };
        assert_eq!((c.addr.port(), c.supervise), (9, Some(args(&["prog"]))));
        let Command::Serve(c) = parse_args(&[], None).unwrap() else { panic!() };
        assert_eq!(c.supervise, None);
        assert!(parse_args(&args(&["--supervise"]), None).is_err());
        assert!(parse_args(&args(&["--supervise", " "]), None).is_err());
    }

    #[test]
    fn data_dir_from_flag_then_env_and_only_a_full_path() {
        let (one, two) = (std::env::temp_dir().join("one"), std::env::temp_dir().join("two"));
        let Command::Serve(c) = parse_args(&args(&["--data-dir", one.to_str().unwrap()]), None).unwrap() else { panic!() };
        assert_eq!(c.data_dir_or(Some(two.clone().into())), Ok(Some(one)));
        let Command::Serve(c) = parse_args(&[], None).unwrap() else { panic!() };
        assert_eq!(c.data_dir_or(Some(two.clone().into())), Ok(Some(two)));
        assert_eq!(c.data_dir_or(Some("".into())), Ok(None));
        assert_eq!(c.data_dir_or(None), Ok(None));
        assert!(c.data_dir_or(Some("state".into())).is_err());
        assert!(parse_args(&args(&["--data-dir", "state"]), None).is_err());
        assert!(parse_args(&args(&["--data-dir"]), None).is_err());
    }

    #[test]
    fn the_task_engine_is_off_unless_asked_for() {
        let seated = |a: &[&str]| matches!(parse_args(&args(a), None), Ok(Command::Serve(c)) if c.task_engine);
        assert!(!seated(&[]) && !seated(&["--allow-pty"]) && seated(&["--task-engine"]));
        assert!(!seated(&["--supervise", "prog", "--task-engine"]), "an argument of the supervised program");
    }

    #[test]
    fn flags_and_unknown_args() {
        let pty = |a: &[&str]| matches!(parse_args(&args(a), None), Ok(Command::Serve(c)) if c.allow_pty);
        assert!(!pty(&[]) && pty(&["--allow-pty"]));
        assert!(!pty(&["--supervise", "prog", "--allow-pty"]), "an argument of the supervised program");
        assert_eq!(parse_args(&args(&["--print-spec"]), None).unwrap(), Command::PrintSpec);
        assert_eq!(parse_args(&args(&["--version"]), None).unwrap(), Command::Version);
        assert_eq!(parse_args(&args(&["-h"]), None).unwrap(), Command::Help);
        assert!(parse_args(&args(&["--nope"]), None).is_err());
        assert!(parse_args(&args(&["--port"]), None).is_err());
        assert!(parse_args(&args(&["--heartbeat-secs", "0"]), None).is_err());
    }
}
