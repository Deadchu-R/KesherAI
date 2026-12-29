//! Where the agent's pointer went (`cursor-trail.ts`), for the app to draw.

const KEEP_MS: f64 = 3000.0;
const KEEP: usize = 8;

/// One way the pointer went.
#[derive(Debug, Clone, PartialEq)]
pub struct Path {
    /// Its number.
    pub seq: u64,
    /// `move` or `drag`.
    pub kind: &'static str,
    /// The points, in screen units.
    pub points: Vec<(f64, f64)>,
    at: f64,
}

/// The last few ways the pointer went.
#[derive(Debug, Default)]
pub struct Trail {
    paths: Vec<Path>,
    seq: u64,
}

impl Trail {
    /// Keeps a path that goes somewhere.
    pub fn add(&mut self, kind: &'static str, points: Vec<(f64, f64)>, now: f64) {
        if !points.iter().any(|p| Some(p) != points.first()) {
            return;
        }
        self.seq += 1;
        self.paths.push(Path { seq: self.seq, kind, points, at: now });
        if self.paths.len() > KEEP {
            self.paths.remove(0);
        }
    }

    /// The last number, and the fresh paths after `after`.
    pub fn since(&self, after: u64, now: f64) -> (u64, Vec<&Path>) {
        let from = if after > self.seq { 0 } else { after };
        (self.seq, self.paths.iter().filter(|p| p.seq > from && now - p.at < KEEP_MS).collect())
    }
}
