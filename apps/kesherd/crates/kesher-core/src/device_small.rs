//! Three small device helpers: telling the owner when the "access from anywhere" address changes
//! (packages/core/src/link-watch.ts), finding another computer's address (device-address.ts) and choosing where a
//! question from the phone is answered (phone-route.ts). Library only: the app still does all three.

use std::path::PathBuf;
use std::sync::{mpsc, Arc};
use std::time::Duration;

use crate::engines::js::{encode_component, truthy};
use crate::json::Value;

/// How often the host calls [`LinkWatch::check`].
pub const CHECK_EVERY_MS: u64 = 60_000;
/// How long the last-known address gets before the others are tried too (`LAST_ADDRESS_MS`).
pub const LAST_ADDRESS_MS: u64 = 2500;

/// What [`LinkWatch`] asks of its host.
pub trait LinkHost {
    /// The address now; nothing while the tunnel is off.
    fn current(&self) -> Option<String>;
    /// Sends the new link (the address with the access key). A failure is not reported.
    fn tell(&self, link: &str, address: &str);
    /// The access key for the link.
    fn token(&self) -> String;
    /// The time now, ms since 1970.
    fn now_ms(&self) -> f64;
}

/// Tells the user when the address changes.
pub struct LinkWatch<H: LinkHost> {
    host: H,
    file: PathBuf,
    last: Option<Value>,
}

impl<H: LinkHost> LinkWatch<H> {
    /// Reads the last address told from `file` (`start` without its first check).
    ///
    /// # Errors
    /// The file can be read and is not a JSON value with members, as the app fails then too.
    pub fn open(host: H, file: PathBuf) -> Result<Self, &'static str> {
        let last = match std::fs::read(&file) {
            Err(_) => None,
            Ok(bytes) => match Value::parse(&String::from_utf8_lossy(&bytes)) {
                None | Some(Value::Null) => return Err("the saved address cannot be read"),
                Some(saved) => saved.get("url").cloned(),
            },
        };
        Ok(LinkWatch { host, file, last })
    }

    /// `check`: true when a new address was told.
    pub fn check(&mut self) -> bool {
        let Some(url) = self.host.current().filter(|u| !u.is_empty()) else { return false };
        if self.last.as_ref().and_then(Value::as_str) == Some(url.as_str()) {
            return false;
        }
        let first = self.last.is_none();
        self.last = Some(Value::text(url.as_str()));
        let saved = Value::Obj(vec![("url".into(), Value::text(url.as_str())), ("at".into(), Value::Str(crate::local_time::iso(self.host.now_ms())))]);
        let _ = std::fs::write(&self.file, saved.write());
        // The very first address is not news.
        if first {
            return false;
        }
        let link = format!("{}/?token={}", url.strip_suffix('/').unwrap_or(&url), encode_component(&self.host.token()));
        self.host.tell(&link, &url);
        true
    }
}

fn no_slash(url: &str) -> &str {
    url.strip_suffix('/').unwrap_or(url)
}

/// `addressOrder`: the last-known address first, when the computer still publishes it; each address once.
pub fn address_order(urls: &[String], last: Option<&str>) -> Vec<String> {
    let mut clean: Vec<String> = Vec::new();
    for url in urls.iter().map(|u| no_slash(u)) {
        if !clean.iter().any(|c| c == url) {
            clean.push(url.to_string());
        }
    }
    if let Some(last) = last.map(no_slash).filter(|l| !l.is_empty()) {
        if let Some(at) = clean.iter().position(|c| c == last) {
            let first = clean.remove(at);
            clean.insert(0, first);
        }
    }
    clean
}

/// Asks one address.
pub type Probe<T> = dyn Fn(&str) -> Option<T> + Send + Sync;

/// `findAddress`: the last-known address alone first (up to `last_ms`), then every address at once, the first to answer
/// wins. Nothing when none answers. A probe that is still running when the answer is there is left to end by itself.
pub fn find_address<T: Send + 'static>(
    urls: &[String],
    last: Option<&str>,
    probe: Arc<Probe<T>>,
    last_ms: u64,
) -> Option<(String, T)> {
    let order = address_order(urls, last);
    let start = |addresses: &[String]| {
        let (send, receive) = mpsc::channel();
        for url in addresses {
            let (url, send, probe) = (url.clone(), send.clone(), probe.clone());
            std::thread::spawn(move || {
                let answer = probe(&url);
                let _ = send.send((url, answer));
            });
        }
        receive
    };
    if order.first().map(String::as_str) == last.map(no_slash) && !order.is_empty() {
        if let Ok((url, Some(value))) = start(&order[..1]).recv_timeout(Duration::from_millis(last_ms)) {
            return Some((url, value));
        }
    }
    let receive = start(&order);
    let found = receive.iter().find_map(|(url, answer)| answer.map(|value| (url, value)));
    found
}

/// `routePhoneQuestion`: `state` is `{game, cpu?: {loaded, allowedToLoad}, gpu?: {loaded}, providers, quotaOut?}`; the
/// answer is where the question goes (`cpu`, `gpu`, `provider` or `none`) and why.
pub fn route_phone_question(state: &Value) -> (&'static str, String) {
    let out = match state.get("quotaOut") {
        Some(Value::Arr(names)) if !names.is_empty() => format!("; quota out: {}", names.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ")),
        _ => String::new(),
    };
    let cloud = |reason: &str| {
        if state.get("providers").and_then(Value::as_f64).is_some_and(|n| n > 0.0) {
            ("provider", format!("{reason}{out}"))
        } else {
            ("none", format!("{reason}{out}; no provider with quota left"))
        }
    };
    let is = |model: &str, key: &str| state.get(model).and_then(|m| m.get(key)).is_some_and(truthy);
    if state.get("game").is_some_and(truthy) {
        return cloud("a game runs, no local model");
    }
    if is("cpu", "loaded") {
        return ("cpu", "CPU model is loaded".to_string());
    }
    if is("gpu", "loaded") {
        return ("gpu", "GPU model was already loaded".to_string());
    }
    if is("cpu", "allowedToLoad") {
        return ("cpu", "CPU model, allowed to load now".to_string());
    }
    let set_up = ["cpu", "gpu"].iter().any(|m| state.get(m).is_some_and(truthy));
    cloud(if set_up { "no local model ready (by day nothing is loaded for a phone question)" } else { "no local model set up" })
}
