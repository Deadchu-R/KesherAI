mod golden;

use kesher_core::json::Value;
use kesher_core::study_schedule::{cards_to_review, review, Card, Exam, Grade, ScheduleError, State};

const DAY: i64 = 86_400_000;
const START: i64 = 1_735_689_600_000; // 2025-01-01 00:00 UTC

// Synthetic inputs and expected results checked against the installed ts-fsrs 6.0.0.
#[test]
fn first_review_for_each_grade() {
    let fresh = Card::new(START);
    let cases = [
        (Grade::Again, 60_000, 0.212, 6.4133, State::Learning, 0, 0),
        (Grade::Hard, 330_000, 1.2931, 5.11217071, State::Learning, 0, 0),
        (Grade::Good, 600_000, 2.3065, 2.11810397, State::Learning, 0, 1),
        (Grade::Easy, 8 * DAY, 8.2956, 1.0, State::Review, 8, 0),
    ];
    for (grade, delay, stability, difficulty, state, scheduled_days, learning_steps) in cases {
        assert_eq!(review(&fresh, START, grade, None).unwrap(), Card {
            due: START + delay,
            stability,
            difficulty,
            state,
            scheduled_days,
            learning_steps,
            reps: 1,
            lapses: 0,
            last_review: Some(START),
        });
    }
}

#[test]
fn graduation_review_and_lapse() {
    let learning = review(&Card::new(START), START, Grade::Good, None).unwrap();
    let hard = review(&learning, learning.due, Grade::Hard, None).unwrap();
    assert_eq!((hard.due, hard.learning_steps), (learning.due + 330_000, 1));

    let graduated = review(&learning, learning.due, Grade::Good, None).unwrap();
    assert_eq!((graduated.due, graduated.difficulty, graduated.state), (learning.due + 2 * DAY, 2.11121424, State::Review));
    let now = graduated.due;
    for (grade, days, stability, difficulty) in [
        (Grade::Hard, 8, 7.51735908, 4.74828477),
        (Grade::Good, 11, 10.97104786, 2.1043314),
        (Grade::Easy, 19, 18.53433169, 1.0),
    ] {
        let next = review(&graduated, now, grade, None).unwrap();
        assert_eq!((next.due, next.stability, next.difficulty), (now + days * DAY, stability, difficulty));
    }

    let lapsed = review(&graduated, now, Grade::Again, None).unwrap();
    assert_eq!((lapsed.due, lapsed.state, lapsed.lapses, lapsed.stability), (now + 600_000, State::Relearning, 1, 0.60770166));
    let hard = review(&lapsed, lapsed.due, Grade::Hard, None).unwrap();
    assert_eq!((hard.due, hard.state, hard.lapses), (lapsed.due + 900_000, State::Relearning, 1));
    let recovered = review(&lapsed, lapsed.due, Grade::Good, None).unwrap();
    assert_eq!((recovered.due, recovered.state, recovered.lapses, recovered.stability), (lapsed.due + DAY, State::Review, 1, 0.65979762));

    let higher_target = review(&graduated, now, Grade::Good, Some(0.946)).unwrap();
    assert_eq!(higher_target.due, now + 4 * DAY);
    let mature = Card { stability: 36_500.0, difficulty: 1.0, ..graduated };
    for grade in [Grade::Hard, Grade::Good, Grade::Easy] {
        assert_eq!(review(&mature, now, grade, Some(0.8)).unwrap().scheduled_days, 36_500);
    }
}

#[test]
fn review_elapsed_days_follow_utc_midnight() {
    let now = START + DAY - 30_000;
    let learning = review(&Card::new(now), now, Grade::Again, None).unwrap();
    let next = review(&learning, learning.due, Grade::Good, None).unwrap();
    assert_eq!((next.due, next.stability, next.difficulty), (learning.due + 600_000, 1.88678762, 6.40211507));
    let err = review(&next, now, Grade::Good, None).unwrap_err();
    assert_eq!(err.to_string(), "Invalid delta_t \"-1\"");
}

#[test]
fn invalid_grades_and_memory_are_refused() {
    for rating in [0.0, 1.5, 5.0, f64::NAN] {
        assert_eq!(Grade::try_from(rating).unwrap_err().to_string(), "Rating is 1 to 4.");
    }
    let card = Card { difficulty: 2.0, ..Card::new(START) };
    assert_eq!(review(&card, START, Grade::Good, None), Err(ScheduleError::InvalidMemory { difficulty: 2.0, stability: 0.0 }));
}

#[test]
fn next_card_orders_due_exam_and_backlog_cards() {
    let now = START + 10 * DAY;
    let exam = Exam { at: now + DAY, days_left: 2 };
    let dated = |due, stability, last_review| Card { due, stability, last_review, ..Card::new(now) };
    let cards = [
        dated(now, 2.0, None),
        dated(now - DAY, 2.0, None),
        dated(now - DAY, 4.0, None),
        dated(exam.at + 4 * DAY, 2.0, None),
        dated(exam.at + 2 * DAY, 1.0, Some(now - 3 * DAY)),
        dated(exam.at + 5 * DAY, 2.0, None),
        dated(exam.at + 6 * DAY, 2.0, None),
        dated(exam.at + DAY, 1.0, Some(now - 2 * DAY)),
    ];
    assert_eq!(cards_to_review(&cards, now, 1, None, false), [1]);
    assert_eq!(cards_to_review(&cards, now, 10, None, false), [1, 2, 0]);
    assert_eq!(cards_to_review(&cards, now, 10, Some(exam), false), [1, 2, 0, 4]);
    assert_eq!(cards_to_review(&cards, now, 10, Some(exam), true), [4, 0, 1, 2]);
}

/// An ISO time of the recording (`2026-12-28T08:00:01.000Z`) in Unix milliseconds.
fn millis(iso: &str) -> i64 {
    let n = |from: usize, to: usize| iso[from..to].parse::<i64>().expect("an ISO time");
    let (month, day) = (n(5, 7), n(8, 10));
    let year = n(0, 4) - i64::from(month <= 2);
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let day_of_era = year % 400 * 365 + year % 400 / 4 - year % 400 / 100 + day_of_year;
    let days = year / 400 * 146_097 + day_of_era - 719_468;
    days * DAY + n(11, 13) * 3_600_000 + n(14, 16) * 60_000 + n(17, 19) * 1_000 + n(20, 23)
}

/// The card the TypeScript stored after a review.
fn recorded(result: &Value) -> Card {
    let fsrs = result.get("fsrs").expect("fsrs");
    let number = |key: &str| fsrs.get(key).and_then(Value::as_f64).unwrap_or_else(|| panic!("no {key}"));
    let time = |key: &str| millis(fsrs.get(key).and_then(Value::as_str).expect("a time"));
    Card {
        due: time("due"),
        stability: number("stability"),
        difficulty: number("difficulty"),
        scheduled_days: number("scheduled_days") as u32,
        reps: number("reps") as u64,
        lapses: number("lapses") as u64,
        learning_steps: number("learning_steps") as u32,
        state: [State::New, State::Learning, State::Review, State::Relearning][number("state") as usize],
        last_review: Some(time("last_review")),
    }
}

fn items(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(items)) => items,
        other => panic!("expected a list, got {other:?}"),
    }
}

/// Replays what the real study.ts (with ts-fsrs) recorded in `fixtures/study.jsonl`
/// (tools/identity/fixtures/study.ts): each one-card story, then the queue story's reviews and due order.
#[test]
fn reviews_and_the_queue_match_the_typescript_recording() {
    let (mut stories, mut queue_seen) = (0, 0);
    for (_, story) in golden::cases("study") {
        let name = story.get("name").and_then(Value::as_str).expect("name");
        let queue = name == "queue, exam, backlog";
        let (mut retention, mut card, mut reviewed) = (None, None, 0);
        // The queue story adds Boats 1 to 8 at the start, and rates 1 to 8 in this order.
        let start = millis("2026-12-28T08:00:00.000Z");
        let mut boats = [Card::new(start); 8];
        for step in items(story.get("steps")) {
            let now = millis(step.get("at").and_then(Value::as_str).expect("at"));
            let what = step.get("what").expect("what");
            let result = step.get("result").expect("result");
            if let Value::Arr(what) = what {
                let number = what[1].as_f64().expect("a number");
                match what[0].as_str() {
                    Some("retention") => retention = Some(number),
                    Some("review") if queue => {
                        let at = number as usize - 1;
                        let rating = [3.0, 4.0, 2.0, 1.0, 3.0, 4.0, 3.0, 2.0][at];
                        boats[at] = review(&boats[at], now, Grade::try_from(rating).unwrap(), None).unwrap();
                        assert_eq!(boats[at], recorded(result), "{name}, card {number}");
                    }
                    Some("review") => {
                        let before = card.unwrap_or_else(|| Card::new(now));
                        let next = review(&before, now, Grade::try_from(number).unwrap(), retention).unwrap();
                        assert_eq!(next, recorded(result), "{name} at {now}");
                        card = Some(next);
                        reviewed += 1;
                    }
                    _ => {}
                }
                continue;
            }
            let (limit, exam, backlog) = match what.as_str() {
                Some("all new cards are due" | "due three days later") if queue => (50, None, false),
                // 4 January 2027 at 08:00, four days left (the recording's time zone is UTC).
                Some("queue brings cards forward") => (50, Some(Exam { at: millis("2027-01-04T08:00:00.000Z"), days_left: 4 }), false),
                Some("today's part of it") => (4, None, true),
                _ => continue,
            };
            let fronts: Vec<String> = cards_to_review(&boats, now, limit, exam, backlog).iter().map(|i| format!("Boats {}?", i + 1)).collect();
            let expected: Vec<&str> = items(Some(result)).iter().filter_map(Value::as_str).collect();
            assert_eq!(fronts, expected, "{what:?}");
            queue_seen += 1;
        }
        stories += usize::from(reviewed > 0);
    }
    assert_eq!((stories, queue_seen), (6, 4));
}
