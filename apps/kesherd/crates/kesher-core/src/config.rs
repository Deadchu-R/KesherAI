//! The command line: what to run, where, and how often the event stream beats.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};

use crate::auth::check_bind;
use crate::protocol::{DEFAULT_HEARTBEAT_SECS, DEFAULT_PORT, PORT_ENV};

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
}

/// The usage text.
pub const USAGE: &str = "kesherd [--port N] [--host 127.0.0.1] [--heartbeat-secs N] | --print-spec | --version | --help\n\
The token comes from KESHERD_TOKEN (required, at least 16 characters, never printed). The port: --port, else KESHERD_PORT, else 7429.";

fn parse_port(v: &str) -> Result<u16, String> {
    match v.trim().parse::<u16>() {
        Ok(p) if p > 0 => Ok(p),
        _ => Err(format!("not a port (1-65535): {v}")),
    }
}

/// Reads the command line (without the program name) and the `KESHERD_PORT` value.
pub fn parse_args(args: &[String], env_port: Option<&str>) -> Result<Command, String> {
    let mut port: Option<u16> = None;
    let mut host = IpAddr::V4(Ipv4Addr::LOCALHOST);
    let mut heartbeat_secs = DEFAULT_HEARTBEAT_SECS;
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
            other => return Err(format!("unknown argument: {other}")),
        }
    }
    let port = match (port, env_port.filter(|p| !p.trim().is_empty())) {
        (Some(p), _) => p,
        (None, Some(p)) => parse_port(p).map_err(|e| format!("{PORT_ENV}: {e}"))?,
        (None, None) => DEFAULT_PORT,
    };
    Ok(Command::Serve(Config { addr: SocketAddr::new(host, port), heartbeat_secs }))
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
    fn flags_and_unknown_args() {
        assert_eq!(parse_args(&args(&["--print-spec"]), None).unwrap(), Command::PrintSpec);
        assert_eq!(parse_args(&args(&["--version"]), None).unwrap(), Command::Version);
        assert_eq!(parse_args(&args(&["-h"]), None).unwrap(), Command::Help);
        assert!(parse_args(&args(&["--nope"]), None).is_err());
        assert!(parse_args(&args(&["--port"]), None).is_err());
        assert!(parse_args(&args(&["--heartbeat-secs", "0"]), None).is_err());
    }
}
