//! Prompt cache timing and rate limits (K155), as packages/providers/src/cache-ttl.ts, cache-keeper.ts and
//! rate-limit.ts have them: change them together. `tests/provider_cache.rs` replays what the TypeScript writes. The
//! caller owns the timers: [`CacheKeeper`] says in how long to call [`CacheKeeper::due`].

use std::collections::HashMap;

/// How long the service keeps a prefix.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TtlMode {
    /// Five minutes.
    Short,
    /// An hour.
    Long,
}

impl TtlMode {
    /// `5m` or `1h`.
    pub fn as_str(self) -> &'static str {
        match self {
            TtlMode::Short => "5m",
            TtlMode::Long => "1h",
        }
    }
    fn ttl_ms(self) -> u64 {
        match self {
            TtlMode::Short => 5 * 60_000,
            TtlMode::Long => 60 * 60_000,
        }
    }
    fn refresh_after_ms(self) -> u64 {
        match self {
            TtlMode::Short => 4 * 60_000,
            TtlMode::Long => 50 * 60_000,
        }
    }
}

struct KeyState {
    mode: TtlMode,
    touched: u64,
    kept: Vec<u64>,
}

/// When each conversation's prefix was last used.
#[derive(Default)]
pub struct CacheTtl {
    states: HashMap<String, KeyState>,
}

impl CacheTtl {
    /// What to do now: `preflight`, `none`, `keep-alive` or `switch-1h`, and the mode to write with.
    pub fn decide(&mut self, key: &str, now: u64) -> (&'static str, TtlMode) {
        let Some(s) = self.states.get_mut(key) else { return ("preflight", TtlMode::Short) };
        let age = now.saturating_sub(s.touched);
        if age >= s.mode.ttl_ms() {
            self.states.remove(key);
            return ("preflight", TtlMode::Short);
        }
        if age < s.mode.refresh_after_ms() {
            return ("none", s.mode);
        }
        // Two refreshes within a quarter of an hour: the prefix is long lived.
        if s.mode == TtlMode::Short && s.kept.iter().filter(|&&t| now.saturating_sub(t) <= 15 * 60_000).count() >= 2 {
            s.mode = TtlMode::Long;
            return ("switch-1h", TtlMode::Long);
        }
        ("keep-alive", s.mode)
    }

    /// The prefix was used now, by a real call or (`refresh`) by a keep-alive.
    pub fn touch(&mut self, key: &str, now: u64, refresh: bool) {
        if let Some(s) = self.states.get_mut(key) {
            if refresh {
                s.touched = now;
                s.kept.push(now);
                return;
            }
        }
        let warm = self.states.remove(key).filter(|s| now.saturating_sub(s.touched) < s.mode.ttl_ms());
        let (mode, kept) = warm.map_or((TtlMode::Short, Vec::new()), |s| (s.mode, s.kept));
        self.states.insert(key.to_string(), KeyState { mode, touched: now, kept });
    }

    /// In how long the prefix wants a refresh.
    pub fn keep_alive_in(&self, key: &str, now: u64) -> Option<u64> {
        self.states.get(key).map(|s| (s.touched + s.mode.refresh_after_ms()).saturating_sub(now))
    }

    /// Forgets a conversation.
    pub fn forget(&mut self, key: &str) {
        self.states.remove(key);
    }
}

/// Refreshes in a row with no real call before it stops.
pub const MAX_IDLE_KEEPALIVES: u32 = 3;

/// What a due timer asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Due {
    /// Send a refresh, then call [`CacheKeeper::sent`].
    Send(&'static str, TtlMode),
    /// Too early: wait this long.
    Wait(u64),
    /// Nothing more for this conversation.
    Stop,
}

/// Keeps idle conversations' prefixes warm.
pub struct CacheKeeper {
    ttl: CacheTtl,
    /// Refreshes left, and which real call armed it.
    idle: HashMap<String, (u32, u64)>,
    calls: u64,
    max_idle: u32,
}

impl Default for CacheKeeper {
    fn default() -> Self {
        CacheKeeper::new(MAX_IDLE_KEEPALIVES)
    }
}

impl CacheKeeper {
    /// With its own limit of refreshes.
    pub fn new(max_idle: u32) -> Self {
        CacheKeeper { ttl: CacheTtl::default(), idle: HashMap::new(), calls: 0, max_idle }
    }

    /// A real call starts: the timer stops. Answers the mode to write with.
    pub fn begin(&mut self, key: &str, now: u64) -> TtlMode {
        self.idle.remove(key);
        self.ttl.decide(key, now).1
    }

    /// A real call ended. When the service cached something, answers the timer's ticket and its wait.
    pub fn end(&mut self, key: &str, cached: bool, now: u64) -> Option<(u64, u64)> {
        self.ttl.touch(key, now, false);
        if !cached {
            return None;
        }
        self.calls += 1;
        self.arm(key, self.max_idle, self.calls, now).map(|wait| (self.calls, wait))
    }

    /// Stops one conversation's timer, or all.
    pub fn stop(&mut self, key: Option<&str>) {
        match key {
            Some(key) => {
                self.idle.remove(key);
            }
            None => self.idle.clear(),
        }
    }

    /// Whether a refresh is planned.
    pub fn waiting(&self, key: &str) -> bool {
        self.idle.contains_key(key)
    }

    fn arm(&mut self, key: &str, left: u32, ticket: u64, now: u64) -> Option<u64> {
        let wait = self.ttl.keep_alive_in(key, now).filter(|_| left > 0);
        match wait {
            Some(_) => self.idle.insert(key.to_string(), (left, ticket)),
            None => self.idle.remove(key),
        };
        wait
    }

    fn holds(&self, key: &str, ticket: u64) -> Option<u32> {
        self.idle.get(key).filter(|(_, t)| *t == ticket).map(|(left, _)| *left)
    }

    /// A timer fired.
    pub fn due(&mut self, key: &str, ticket: u64, now: u64) -> Due {
        let Some(left) = self.holds(key, ticket) else { return Due::Stop };
        match self.ttl.decide(key, now) {
            ("none", _) => self.arm(key, left, ticket, now).map_or(Due::Stop, Due::Wait),
            (action @ ("keep-alive" | "switch-1h"), mode) => Due::Send(action, mode),
            _ => {
                self.idle.remove(key);
                Due::Stop
            }
        }
    }

    /// The refresh came back (`ok`) or failed. Answers the next wait.
    pub fn sent(&mut self, key: &str, ticket: u64, ok: bool, now: u64) -> Option<u64> {
        if !ok {
            if self.holds(key, ticket).is_some() {
                self.idle.remove(key);
                self.ttl.forget(key);
            }
            return None;
        }
        // A real call may have started while it was out.
        let left = self.holds(key, ticket)?;
        self.ttl.touch(key, now, true);
        self.arm(key, left - 1, ticket, now)
    }
}

/// Whether an error says the service is limiting the rate.
pub fn is_rate_limit_error(message: &str) -> bool {
    let text = message.to_ascii_lowercase();
    let phrase = ["concurrent", "concurrency", "too many requests", "quota exceeded", "requests per minute", "requests per second", "request per minute", "request per second", "try again later", "try again in"];
    let limit = text.match_indices("rate").any(|(at, _)| {
        let rest = &text[at + 4..];
        rest.starts_with("limit") || rest.strip_prefix(|c: char| c == '_' || c == '-' || crate::agent_rules::js_space(c)).is_some_and(|r| r.starts_with("limit"))
    });
    // `429` on its own, as `\b429\b` finds it.
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let status = text.match_indices("429").any(|(at, _)| !text[..at].ends_with(word) && !text[at + 3..].starts_with(word));
    limit || status || phrase.iter().any(|p| text.contains(p))
}

/// The wait before try `attempt` again; `random` is between 0 and 1.
pub fn limit_backoff_ms(attempt: u32, random: f64) -> u64 {
    let base = 90_000.0_f64.min(30_000.0 + f64::from(attempt.saturating_sub(1)) * 20_000.0);
    90_000.0_f64.min((base + random * 5_000.0 + 0.5).floor()) as u64
}

/// One request at a time for each key, in the order asked.
#[derive(Default)]
pub struct KeyedLine {
    lines: HashMap<String, Vec<u64>>,
    next: u64,
}

impl KeyedLine {
    /// A place in the line.
    pub fn join(&mut self, key: &str) -> u64 {
        self.next += 1;
        self.lines.entry(key.to_string()).or_default().push(self.next);
        self.next
    }

    /// Whether this place's turn came.
    pub fn is_turn(&self, key: &str, ticket: u64) -> bool {
        self.lines.get(key).is_some_and(|line| line.first() == Some(&ticket))
    }

    /// Done, or given up.
    pub fn leave(&mut self, key: &str, ticket: u64) {
        if let Some(line) = self.lines.get_mut(key) {
            line.retain(|&t| t != ticket);
            if line.is_empty() {
                self.lines.remove(key);
            }
        }
    }
}
