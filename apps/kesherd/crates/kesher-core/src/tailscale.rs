//! Tailscale's command line, as packages/core/src/tailscale.ts uses it (DH6.2): HTTPS for the tailnet with
//! `tailscale serve`, Funnel only when the caller says the user chose it, and the addresses the phones are told.
//! Library only: the program is run by a [`Cli`] the caller gives. Change both sides together.
//!
//! Where the TypeScript starts `status --json` twice at once, this starts it once. Stricter, on purpose: a port is not
//! found inside a longer one in `serve status`, and an HTTPS address with a port is not told to the phones.

use crate::json::Value;

/// How long a `status --json` answer is kept, in milliseconds.
pub const READ_TTL_MS: u64 = 60_000;

/// Runs the Tailscale program.
pub trait Cli {
    /// The output of `tailscale <args>`, or what it said when it failed.
    fn run(&mut self, args: &[&str]) -> Result<String, String>;
    /// Milliseconds, for how long an answer is kept.
    fn now_ms(&self) -> u64;
}

/// The command line, with `status --json` answered from a short memory.
pub struct Tailscale<C> {
    cli: C,
    kept: Option<(String, u64)>,
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// `isTailscaleIp`: an address in 100.64.0.0/10, written as JavaScript's rule reads it.
pub fn is_tailscale_ip(ip: &str) -> bool {
    let parts: Vec<&str> = ip.split('.').collect();
    let digits = |p: &str| !p.is_empty() && p.len() <= 3 && p.bytes().all(|b| b.is_ascii_digit());
    let octet = |p: &str| digits(p) && (p.len() < 3 || p.starts_with('1') || (p.starts_with('2') && p <= "255"));
    match parts[..] {
        ["100", second, third, fourth] => digits(second) && !second.starts_with('0') && second.parse().is_ok_and(|n: u32| (64..=127).contains(&n)) && octet(third) && octet(fourth),
        _ => false,
    }
}

/// A MagicDNS name: labels under `ts.net`, at most 200.
fn magic_dns(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let Some(labels) = lower.strip_suffix(".ts.net") else { return false };
    name.len() <= 200
        && labels.split('.').all(|l| (1..=63).contains(&l.len()) && !l.starts_with('-') && !l.ends_with('-') && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
}

/// Whether `serve status` passes requests to this port on an address or on localhost.
fn serves(text: &str, port: u16) -> bool {
    let to = format!(":{port}");
    text.match_indices(&to).any(|(at, _)| {
        if text[at + to.len()..].starts_with(|c: char| c.is_ascii_digit()) {
            return false;
        }
        let before = &text[..at];
        let host = before.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.');
        before.ends_with("localhost") || (host.len() < before.len() && (host.ends_with("http://") || host.ends_with("https://")))
    })
}

/// The first Tailscale sign-in link in a message.
fn login_link(message: &str) -> Option<&str> {
    const START: &str = "https://login.tailscale.com/";
    let rest = &message[message.find(START)?..];
    let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
    (end > START.len()).then(|| &rest[..end])
}

fn dns_name(status: &Value) -> Option<&str> {
    let name = status.get("Self")?.get("DNSName")?.as_str()?;
    Some(name.strip_suffix('.').unwrap_or(name)).filter(|n| !n.is_empty())
}

fn running(status: &Value) -> bool {
    status.get("BackendState").and_then(Value::as_str) == Some("Running")
}

impl<C: Cli> Tailscale<C> {
    /// The command line behind `cli`.
    pub fn new(cli: C) -> Self {
        Tailscale { cli, kept: None }
    }

    /// The program's runner.
    pub fn cli(&mut self) -> &mut C {
        &mut self.cli
    }

    /// A command that may change something: the next look at the status is fresh.
    fn command(&mut self, args: &[&str]) -> Result<String, String> {
        let out = self.cli.run(args);
        self.kept = None;
        out
    }

    /// `status --json`, parsed; a failure is never kept.
    fn read_status(&mut self) -> Result<Value, String> {
        let now = self.cli.now_ms();
        let text = match &self.kept {
            Some((text, until)) if now < *until => text.clone(),
            _ => {
                let text = self.cli.run(&["status", "--json"])?;
                self.kept = Some((text.clone(), self.cli.now_ms() + READ_TTL_MS));
                text
            }
        };
        Value::parse(&text).ok_or_else(|| "the status is not JSON".to_string())
    }

    fn state(&mut self, port: u16) -> Vec<(&'static str, Value)> {
        let status = match self.read_status() {
            Ok(status) => status,
            Err(said) => {
                let said = said.to_lowercase();
                let installed = !said.contains("not found") && !said.contains("enoent");
                return vec![("installed", Value::Bool(installed)), ("running", Value::Bool(false)), ("on", Value::Bool(false))];
            }
        };
        // An older Tailscale has no `serve status`.
        let on = self.command(&["serve", "status", "--json"]).is_ok_and(|text| serves(&text, port));
        let mut state = vec![("installed", Value::Bool(true)), ("running", Value::Bool(running(&status))), ("on", Value::Bool(on))];
        if let Some(dns) = dns_name(&status) {
            state.push(("url", Value::text(format!("https://{dns}"))));
        }
        state
    }

    /// Whether HTTPS through Tailscale is possible, and on: what the settings page shows.
    pub fn status(&mut self, port: u16) -> Value {
        object(self.state(port))
    }

    /// This computer's Tailscale IPv4 address and MagicDNS name; empty when Tailscale is not running.
    pub fn this_computer(&mut self) -> Value {
        let mut out = Vec::new();
        if let Some(status) = self.read_status().ok().filter(running) {
            if let Some(Value::Arr(ips)) = status.get("Self").and_then(|s| s.get("TailscaleIPs")) {
                if let Some(ip) = ips.iter().filter_map(Value::as_str).find(|ip| is_tailscale_ip(ip)) {
                    out.push(("ip", Value::text(ip)));
                }
            }
            if let Some(dns) = dns_name(&status) {
                out.push(("dns", Value::text(dns)));
            }
        }
        object(out)
    }

    /// What the phones are told for the backup path, or `None` when there is nothing safe to tell.
    pub fn direct(&mut self, port: u16) -> Option<Value> {
        let me = self.this_computer();
        let state = object(self.state(port));
        let mut out = Vec::new();
        if state.get("on") == Some(&Value::Bool(true)) {
            let host = state.get("url").and_then(Value::as_str).filter(|u| u.len() <= 220).and_then(|u| u.strip_prefix("https://"));
            if let Some(host) = host.filter(|h| magic_dns(h)) {
                out.push(("url", Value::text(format!("https://{}", host.to_ascii_lowercase()))));
            }
        }
        if let Some(ip) = me.get("ip") {
            out.push(("ip", ip.clone()));
        }
        if let Some(dns) = me.get("dns").and_then(Value::as_str).map(|d| d.strip_suffix('.').unwrap_or(d)).filter(|d| magic_dns(d)) {
            out.push(("dns", Value::text(dns.to_ascii_lowercase())));
        }
        (!out.is_empty()).then(|| object(out))
    }

    /// Whether anything on this computer is open to the internet through Tailscale.
    pub fn funnel_active(&mut self) -> bool {
        let Some(serve) = self.command(&["serve", "status", "--json"]).ok().and_then(|t| Value::parse(&t)) else { return false };
        matches!(serve.get("AllowFunnel"), Some(Value::Obj(all)) if all.iter().any(|(_, v)| *v == Value::Bool(true)))
    }

    /// Turns a Funnel left on into tailnet-only `serve` (when `target` is given). Returns whether one was on.
    pub fn close_funnel(&mut self, port: u16, target: Option<&str>) -> bool {
        if !self.funnel_active() {
            return false;
        }
        self.funnel_off();
        if let Some(target) = target {
            self.enable(port, target);
        }
        true
    }

    /// Starts `serve` or `funnel` on 443 towards `target`; a refusal becomes the state's `hint`.
    fn open(&mut self, verb: &str, port: u16, target: &str, advice: &str) -> Value {
        let to = format!("http://{target}:{port}");
        let failed = self.command(&[verb, "--bg", "--https=443", &to]).err();
        let mut state = self.state(port);
        if let Some(said) = failed {
            let hint = match login_link(&said) {
                Some(link) => format!("{advice}{link}"),
                None => kesher_base::js::head(&said, 400).to_string(),
            };
            state.push(("hint", Value::text(hint)));
        }
        object(state)
    }

    /// Tailnet-only HTTPS to KesherAI at this computer's Tailscale address, so its requests still need a key.
    pub fn enable(&mut self, port: u16, target: &str) -> Value {
        self.open("serve", port, target, "Turn on HTTPS for your tailnet first: ")
    }

    /// The same address open to the internet. The caller checks that the user allowed it.
    pub fn funnel(&mut self, port: u16, target: &str) -> Value {
        self.open("funnel", port, target, "Allow Funnel for this computer in Tailscale first (open, approve, then try again): ")
    }

    /// Stops Funnel (and with it the tailnet HTTPS: they share port 443).
    pub fn funnel_off(&mut self) {
        let _ = self.command(&["funnel", "--https=443", "off"]);
    }

    /// The game server on its own HTTPS port. `funnel` only when the user allowed Funnel for KesherAI itself.
    pub fn game(&mut self, port: u16, target: &str, funnel: bool) -> Result<(), String> {
        let to = format!("http://{target}:{port}");
        self.command(&[if funnel { "funnel" } else { "serve" }, "--bg", "--https=8443", &to]).map(drop)
    }

    /// Turns the game's HTTPS port off.
    pub fn game_off(&mut self) {
        for verb in ["serve", "funnel"] {
            let _ = self.command(&[verb, "--https=8443", "off"]);
        }
    }

    /// Turns the tailnet HTTPS off.
    pub fn disable(&mut self, port: u16) -> Value {
        let _ = self.command(&["serve", "--https=443", "off"]);
        self.status(port)
    }
}
