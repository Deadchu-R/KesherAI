//! Keeps the use of Tailscale safe and the backup path known, as packages/core/src/tailscale-watch.ts (DH6.2): a
//! Funnel the user did not choose is closed at start, and the addresses are read again every [`REFRESH_MS`]: the
//! caller calls [`TailscaleWatch::tick`], and the time is the [`Cli`]'s clock. Change both sides together.

use crate::json::Value;
use crate::tailscale::{Cli, Tailscale};

/// How often the caller reads the addresses again.
pub const REFRESH_MS: u64 = 10 * 60_000;

/// KesherAI's port and the settings read at start.
#[derive(Debug, Clone, Copy)]
pub struct Settings {
    /// KesherAI's port.
    pub port: u16,
    /// The user chose Funnel.
    pub allow_funnel: bool,
    /// Remote access is on.
    pub remote_on: bool,
}

/// This computer's tailnet addresses, as read last.
#[derive(Debug, Default)]
pub struct TailscaleWatch {
    last: Option<Value>,
    /// When the next read is due; none before a start and after a stop.
    due: Option<u64>,
}

impl TailscaleWatch {
    /// The addresses read last.
    pub fn current(&self) -> Option<&Value> {
        self.last.as_ref()
    }

    /// At start, once: closes a Funnel the user did not choose. Returns the warning to log when one was closed. The
    /// caller then calls [`TailscaleWatch::refresh`].
    pub fn close_unchosen<C: Cli>(&self, ts: &mut Tailscale<C>, settings: Settings) -> Option<String> {
        if settings.allow_funnel {
            return None;
        }
        let me = settings.remote_on.then(|| ts.this_computer());
        let ip = me.as_ref().and_then(|m| m.get("ip")).and_then(Value::as_str);
        ts.close_funnel(settings.port, ip).then(|| {
            let served = if ip.is_some() { "; KesherAI is served to the tailnet only" } else { "" };
            format!("[tailscale] a Funnel (open to the internet) was on and is now off{served}")
        })
    }

    /// `start`: closes a Funnel the user did not choose, reads the addresses and sets the timer. Returns the warning
    /// to log, and the change of addresses as [`TailscaleWatch::refresh`] gives it.
    pub fn start<C: Cli>(&mut self, ts: &mut Tailscale<C>, settings: Settings) -> (Option<String>, Option<Option<Value>>) {
        let warning = self.close_unchosen(ts, settings);
        let changed = self.refresh(ts, settings.port);
        if self.due.is_none() {
            self.due = Some(ts.cli().now_ms() + REFRESH_MS);
        }
        (warning, changed)
    }

    /// Reads the addresses when [`REFRESH_MS`] passed since the last timed read.
    pub fn tick<C: Cli>(&mut self, ts: &mut Tailscale<C>, port: u16) -> Option<Option<Value>> {
        let now = ts.cli().now_ms();
        if self.due.is_none_or(|due| now < due) {
            return None;
        }
        self.due = Some(now + REFRESH_MS);
        self.refresh(ts, port)
    }

    /// Stops the timed reads.
    pub fn stop(&mut self) {
        self.due = None;
    }

    /// Reads the addresses again. `Some` when they changed, with what they are now.
    pub fn refresh<C: Cli>(&mut self, ts: &mut Tailscale<C>, port: u16) -> Option<Option<Value>> {
        let next = ts.direct(port);
        (next != self.last).then(|| {
            self.last = next.clone();
            next
        })
    }
}
