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
