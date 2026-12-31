//! Scheduling rules used by KesherAI study cards.
//!
//! Timestamps are Unix milliseconds, supplied by the caller.

const MINUTE: i64 = 60_000;
const DAY: i64 = 1_440 * MINUTE;
const MAX_INTERVAL: u32 = 36_500;
const MIN_STABILITY: f64 = 0.001;
const DEFAULT_RETENTION: f64 = 0.90;

// Default FSRS-6 weights from ts-fsrs 6.0.0. KesherAI enables short-term
// scheduling, disables fuzz, and overrides only the desired retention.
const W: [f64; 21] = [
    0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835,
    0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
];

/// The scheduling state stored with a study card.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum State {
    New,
    Learning,
    Review,
    Relearning,
}

/// The four grades accepted by a study review.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Grade {
    Again = 1,
    Hard = 2,
    Good = 3,
    Easy = 4,
}

impl TryFrom<f64> for Grade {
    type Error = ScheduleError;

    fn try_from(rating: f64) -> Result<Self, Self::Error> {
        match rating {
            1.0 => Ok(Self::Again),
            2.0 => Ok(Self::Hard),
            3.0 => Ok(Self::Good),
            4.0 => Ok(Self::Easy),
            _ => Err(ScheduleError::InvalidRating),
        }
    }
}

/// Refusals from the study review or its FSRS model.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ScheduleError {
    InvalidRating,
    NegativeElapsedDays(i64),
    InvalidMemory {
        difficulty: f64,
        stability: f64,
    },
}

impl std::fmt::Display for ScheduleError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidRating => f.write_str("Rating is 1 to 4."),
            Self::NegativeElapsedDays(days) => write!(f, "Invalid delta_t \"{days}\""),
            Self::InvalidMemory {
                difficulty,
                stability,
            } => {
                write!(
                    f,
                    "Invalid memory state {{ difficulty: {difficulty}, stability: {stability} }}"
                )
            }
        }
    }
}

impl std::error::Error for ScheduleError {}

/// The persisted FSRS fields used by the study scheduler.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Card {
    pub due: i64,
    pub stability: f64,
    pub difficulty: f64,
    pub scheduled_days: u32,
    pub reps: u64,
    pub lapses: u64,
    pub learning_steps: u32,
    pub state: State,
    pub last_review: Option<i64>,
}

impl Card {
    /// A fresh card is due immediately.
    pub fn new(now: i64) -> Self {
        Self {
            due: now,
            stability: 0.0,
            difficulty: 0.0,
            scheduled_days: 0,
            reps: 0,
            lapses: 0,
            learning_steps: 0,
            state: State::New,
            last_review: None,
        }
    }
}

/// Apply a review using the course's retention target (default 0.90).
/// The timestamp inputs must be valid JavaScript Date values.
pub fn review(
    card: &Card,
    now: i64,
    grade: Grade,
    retention: Option<f64>,
) -> Result<Card, ScheduleError> {
    let elapsed_days = match (card.state, card.last_review) {
        (State::New, _) | (_, None) => 0,
        (_, Some(last)) => now.div_euclid(DAY) - last.div_euclid(DAY),
    };
    if elapsed_days < 0 {
        return Err(ScheduleError::NegativeElapsedDays(elapsed_days));
    }
    if (card.difficulty != 0.0 || card.stability != 0.0)
        && (card.difficulty < 1.0 || card.stability < MIN_STABILITY)
    {
        return Err(ScheduleError::InvalidMemory {
            difficulty: card.difficulty,
            stability: card.stability,
        });
    }

    let retention = retention
        .filter(|value| value.is_finite())
        .map_or(DEFAULT_RETENTION, |value| {
            (value.clamp(0.80, 0.95) * 100.0).round() / 100.0
        });
    let (stability, difficulty) = next_memory(card, elapsed_days, grade);
    let mut next = Card {
        stability,
        difficulty,
        reps: card.reps.saturating_add(1),
        last_review: Some(now),
        ..*card
    };

    if let Some((delay, step)) = learning_step(card, grade) {
        next.state = match card.state {
            State::New | State::Learning => State::Learning,
            State::Review | State::Relearning => State::Relearning,
        };
        next.learning_steps = step;
        next.scheduled_days = 0;
        next.due = now + delay;
    } else {
        next.state = State::Review;
        next.learning_steps = 0;
        next.scheduled_days = if card.state == State::Review && grade != Grade::Again {
            review_interval(card, elapsed_days, grade, retention)
        } else {
            interval(stability, retention)
        };
        next.due = now + i64::from(next.scheduled_days) * DAY;
    }
    if card.state == State::Review && grade == Grade::Again {
        next.lapses = card.lapses.saturating_add(1);
    }
    Ok(next)
}

fn learning_step(card: &Card, grade: Grade) -> Option<(i64, u32)> {
    let step = card.learning_steps;
    match (card.state, step, grade) {
        (State::New | State::Learning, 0 | 1, Grade::Again) => Some((MINUTE, 0)),
        // Hard averages the first two steps (5.5 minutes).
        (State::New | State::Learning, 0 | 1, Grade::Hard) => Some((330_000, step)),
        (State::New | State::Learning, 0, Grade::Good) => Some((10 * MINUTE, 1)),
        (State::Review | State::Relearning, 0, Grade::Again) => Some((10 * MINUTE, 0)),
        (State::Relearning, 0, Grade::Hard) => Some((15 * MINUTE, 0)),
        _ => None,
    }
}

fn round8(value: f64) -> f64 {
    // Math.round chooses the larger integer at a tie, including for negatives.
    let scaled = value * 100_000_000.0;
    let floor = scaled.floor();
    let rounded = if scaled - floor >= 0.5 { floor + 1.0 } else { floor };
    rounded / 100_000_000.0
}

fn initial_difficulty(grade: f64) -> f64 {
    round8(W[4] - ((grade - 1.0) * W[5]).exp() + 1.0)
}

fn decay_factor() -> f64 {
    round8(((-W[20]).recip() * DEFAULT_RETENTION.ln()).exp() - 1.0)
}

fn next_memory(card: &Card, elapsed_days: i64, grade: Grade) -> (f64, f64) {
    let (d, s) = (card.difficulty, card.stability);
    let rating = f64::from(grade as u8);
    if d == 0.0 && s == 0.0 {
        return (
            W[grade as usize - 1],
            initial_difficulty(rating).clamp(1.0, 10.0),
        );
    }

    let delta = round8(-W[6] * (rating - 3.0) * (10.0 - d) / 9.0);
    let difficulty =
        round8(W[7] * initial_difficulty(4.0) + (1.0 - W[7]) * (d + delta)).clamp(1.0, 10.0);
    let bound = |value: f64| round8(value.clamp(MIN_STABILITY, f64::from(MAX_INTERVAL)));
    let stability = if elapsed_days == 0 {
        let growth = s.powf(-W[19]) * (W[17] * (rating - 3.0 + W[18])).exp();
        let growth = if grade == Grade::Again { growth } else { growth.max(1.0) };
        bound(s * growth)
    } else {
        let recall = round8((1.0 + decay_factor() * elapsed_days as f64 / s).powf(-W[20]));
        if grade == Grade::Again {
            let forgotten = bound(
                W[11] * d.powf(-W[12]) * ((s + 1.0).powf(W[13]) - 1.0)
                    * ((1.0 - recall) * W[14]).exp(),
            );
            round8(s / (W[17] * W[18]).exp())
                .max(MIN_STABILITY)
                .min(forgotten)
        } else {
            let hard = if grade == Grade::Hard { W[15] } else { 1.0 };
            let easy = if grade == Grade::Easy { W[16] } else { 1.0 };
            let growth = W[8].exp() * (11.0 - d) * s.powf(-W[9])
                * (((1.0 - recall) * W[10]).exp() - 1.0) * hard * easy;
            bound(s * (1.0 + growth))
        }
    };
    (stability, difficulty)
}

fn interval(stability: f64, retention: f64) -> u32 {
    (stability / decay_factor() * (retention.powf((-W[20]).recip()) - 1.0))
        .round()
        .max(1.0) as u32
}

fn review_interval(card: &Card, elapsed_days: i64, grade: Grade, retention: f64) -> u32 {
    let days = |grade| interval(next_memory(card, elapsed_days, grade).0, retention);
    let hard = days(Grade::Hard).min(MAX_INTERVAL);
    if grade == Grade::Hard {
        return hard;
    }
    let good = days(Grade::Good).max(hard + 1).min(MAX_INTERVAL);
    if grade == Grade::Good {
        return good;
    }
    days(Grade::Easy).max(good + 1).min(MAX_INTERVAL)
}

/// The exam cutoff and days left from the course's local calendar.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Exam {
    /// The exam date at 08:00 local time, expressed in Unix milliseconds.
    pub at: i64,
    /// The whole days left as reported by the study exam plan.
    pub days_left: usize,
}

/// Indices of the cards to review. Due dates sort earliest first. An exam can
/// add cards scheduled past its cutoff to fill the day's planned share.
/// Backlog mode prioritizes low stability, then the most recent due date.
pub fn cards_to_review(
    cards: &[Card],
    now: i64,
    limit: usize,
    exam: Option<Exam>,
    backlog: bool,
) -> Vec<usize> {
    let mut due: Vec<_> = (0..cards.len()).filter(|&i| cards[i].due <= now).collect();
    due.sort_by_key(|&i| cards[i].due);

    if let Some(exam) = exam.filter(|exam| now <= exam.at + DAY) {
        let mut ahead: Vec<_> = (0..cards.len())
            .filter(|&i| {
                let card = &cards[i];
                card.due > exam.at && card.last_review.is_none_or(|last| last < now - 2 * DAY)
            })
            .collect();
        // The plan counts every eligible post-exam card, even during the
        // grace day when one of them can also be due.
        let per_day = (due.len() + ahead.len()).div_ceil(exam.days_left.max(1));
        let remaining = per_day.saturating_sub(due.len());
        ahead.sort_by_key(|&i| cards[i].due);
        due.extend(ahead.into_iter().take(remaining));
    }

    if backlog {
        due.truncate(100_000);
        due.sort_by(|&a, &b| {
            cards[a].stability
                .partial_cmp(&cards[b].stability)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| cards[b].due.cmp(&cards[a].due))
        });
    }
    due.truncate(limit);
    due
}
