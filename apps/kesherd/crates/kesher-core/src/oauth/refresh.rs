//! Renewing (SIGN-03; mcp-token-store.ts `TokenRefreshGate` and mcp.ts `doRefresh`): one refresh per server at a time,
//! shared by everyone asking, so a rotating token is spent once. The new one waits in the [`Holder`] until the app has
//! sealed it. A token goes only to the origin its sign-in was made for.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError, TryLockError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::flow::{self, Web};
use super::tokens::{Holder, SignIn};
use crate::mcp::SignIns;
use crate::net::url::Url;

#[derive(Default)]
struct Flight {
    turn: Mutex<()>,
    done: AtomicU64,
    renewed: AtomicBool,
}

type Clock = Box<dyn Fn() -> f64 + Send + Sync>;

/// The one place that renews the sign-ins of a [`Holder`].
pub struct Refresher<W: Web> {
    holder: Arc<Holder>,
    web: W,
    now: Clock,
    flights: Mutex<HashMap<String, Arc<Flight>>>,
}

/// Ms since 1970.
pub fn system_now() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
}

fn origin(url: &str) -> Option<(&'static str, String, Option<u16>)> {
    Url::parse(url).map(|u| (u.protocol, u.host, u.port))
}

impl<W: Web> Refresher<W> {
    pub fn new(holder: Arc<Holder>, web: W, now: impl Fn() -> f64 + Send + Sync + 'static) -> Self {
        Refresher { holder, web, now: Box::new(now), flights: Mutex::default() }
    }

    pub fn holder(&self) -> &Arc<Holder> {
        &self.holder
    }

    /// Waits, at most `wait`, for the refreshes running now, so that the tokens they bring are in the [`Holder`]: asked
    /// before the changes are read, or a Stop right after would drop a rotated token.
    pub fn settle(&self, wait: Duration) {
        let flights: Vec<Arc<Flight>> = self.flights.lock().unwrap_or_else(PoisonError::into_inner).values().cloned().collect();
        let end = Instant::now() + wait;
        for flight in flights {
            while matches!(flight.turn.try_lock(), Err(TryLockError::WouldBlock)) && Instant::now() < end {
                std::thread::sleep(Duration::from_millis(20));
            }
        }
    }

    /// The access token for this address, renewed a minute before it ends; `None` for another origin.
    pub fn token_for(&self, id: &str, url: &str) -> Option<String> {
        let held = self.holder.get(id)?;
        if origin(&held.resource).is_none() || origin(&held.resource) != origin(url) {
            return None;
        }
        if held.expires_at.is_some_and(|at| at < (self.now)() + 60_000.0) && held.refresh_token.is_some() {
            self.renew(id, Some(&held.access_token));
        }
        self.holder.get(id).map(|s| s.access_token)
    }

    /// Renews a server's access token; false when it could not. With `stale`, the token a 401 came with: when it was
    /// already replaced nothing is sent.
    pub fn renew(&self, id: &str, stale: Option<&str>) -> bool {
        let flight = Arc::clone(self.flights.lock().unwrap_or_else(PoisonError::into_inner).entry(id.to_string()).or_default());
        let before = flight.done.load(Ordering::SeqCst);
        if let (Some(stale), Some(now)) = (stale, self.holder.get(id)) {
            if now.access_token != stale {
                return true;
            }
        }
        let _turn = flight.turn.lock().unwrap_or_else(PoisonError::into_inner);
        // Another caller's refresh ran while this one waited: its answer is this one's.
        if flight.done.load(Ordering::SeqCst) != before {
            return flight.renewed.load(Ordering::SeqCst);
        }
        // Renewed between the look above and the turn.
        if let (Some(stale), Some(now)) = (stale, self.holder.get(id)) {
            if now.access_token != stale {
                return true;
            }
        }
        let renewed = self.send(id);
        flight.renewed.store(renewed, Ordering::SeqCst);
        flight.done.fetch_add(1, Ordering::SeqCst);
        renewed
    }

    fn send(&self, id: &str) -> bool {
        let Some(taken) = self.holder.take(id) else { return false };
        let old = &taken.sign_in;
        let Some(refresh) = old.refresh_token.clone() else { return false };
        match flow::refresh_tokens(&self.web, old, &refresh, (self.now)()) {
            Ok(t) => {
                let next = SignIn {
                    access_token: t.access_token,
                    // The old one is kept only when the service sent no new one.
                    refresh_token: t.refresh_token.or(Some(refresh)),
                    expires_at: t.expires_at,
                    scope: t.scope.or_else(|| old.scope.clone()),
                    ..old.clone()
                };
                self.holder.keep(id, &taken, Some(next))
            }
            Err(why) => {
                if why.invalid {
                    self.holder.keep(id, &taken, None);
                }
                false
            }
        }
    }
}

/// Where the MCP client (`crate::mcp`) plugs in. A client secret the user types is not taken here: the app seals it.
impl<W: Web> SignIns for Refresher<W> {
    fn token(&self, id: &str, url: &str) -> Option<String> {
        self.token_for(id, url)
    }
    fn refresh(&self, id: &str, stale: &str) -> bool {
        self.renew(id, Some(stale))
    }
    fn forget(&self, id: &str) {
        self.holder.forget(id);
    }
}
