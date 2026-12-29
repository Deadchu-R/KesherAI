//! `live_quiz` answers what `packages/core/src/live-quiz.ts` answered (`live-quiz.identity.test.ts`).

use kesher_core::json::Value;
use kesher_core::live_quiz::{live_page, Question, Random, Refused, Room, Rooms};

/// The n-th token is sixteen bytes of n.
struct Counted(u8);

impl Random for Counted {
    fn sixteen(&mut self) -> Result<[u8; 16], String> {
        self.0 += 1;
        Ok([self.0; 16])
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("{key}"))
}

/// A number, or one JSON cannot hold written as text.
fn number(v: &Value, key: &str) -> f64 {
    let v = v.get(key).unwrap_or_else(|| panic!("{key}"));
    v.as_f64().unwrap_or_else(|| v.as_str().and_then(|s| s.parse().ok()).expect("a number"))
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("{key}"),
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn state(r: &Room) -> Vec<(&'static str, Value)> {
    vec![("stage", Value::text(r.stage.as_str())), ("qi", Value::number(r.qi as f64)), ("openedAt", Value::number(r.opened_at))]
}

fn refusal(e: Refused) -> Value {
    object(vec![("error", Value::text(e.message)), ("status", Value::number(e.status.into()))])
}

fn question(v: &Value) -> Question {
    Question {
        q: text(v, "q").into(),
        options: list(v, "options").iter().map(|o| o.as_str().expect("text").into()).collect(),
        answer: number(v, "answer"),
        explain: text(v, "explain").into(),
    }
}

/// The calls of one case. A room is kept here by its token; an evicted one is only asked for.
#[derive(Default)]
struct Game {
    rooms: Rooms,
    tokens: Vec<String>,
    pids: Vec<String>,
}

impl Game {
    fn named(list: &[String], v: &Value) -> String {
        match v {
            Value::Num(n) => list.get(n.parse::<usize>().expect("an index")).cloned().unwrap_or_default(),
            v => v.as_str().expect("an id").to_string(),
        }
    }

    fn room(&mut self, step: &Value) -> &mut Room {
        let token = self.tokens[number(step, "room") as usize].clone();
        // The time of creation is never past any room's life.
        self.rooms.get_room(&token, f64::NEG_INFINITY).expect("a room that is there")
    }

    fn call(&mut self, step: &Value, random: &mut Counted) -> Value {
        let id = |list: &[String], key: &str| Self::named(list, step.get(key).expect(key));
        match text(step, "op") {
            "create" => {
                let questions: Vec<Question> = list(step, "questions").iter().map(question).collect();
                match self.rooms.create_room(text(step, "title"), &questions, number(step, "seconds"), number(step, "now"), random) {
                    Ok(r) => {
                        self.tokens.push(r.token.clone());
                        let mut out = vec![
                            ("token", Value::text(&r.token)),
                            ("title", Value::text(&r.title)),
                            ("questions", Value::Arr(r.questions.iter().map(|q| Value::text(&q.q)).collect())),
                        ];
                        out.extend(state(r));
                        out.push(("seconds", Value::number(r.seconds)));
                        out.push(("createdAt", Value::number(r.created_at)));
                        object(out)
                    }
                    Err(e) => refusal(e),
                }
            }
            "get" => Value::Bool(self.rooms.get_room(&id(&self.tokens, "room"), number(step, "now")).is_some()),
            "close" => {
                self.rooms.close_room(&id(&self.tokens, "room"));
                Value::Null
            }
            "advance" => {
                let r = self.room(step);
                r.advance(number(step, "now"));
                object(state(r))
            }
            "join" => match self.room(step).join(text(step, "name"), random) {
                Ok(pid) => {
                    self.pids.push(pid.clone());
                    Value::text(pid)
                }
                Err(e) => refusal(e),
            },
            "answer" => {
                let pid = id(&self.pids, "pid");
                Value::Bool(self.room(step).answer(&pid, number(step, "qi"), number(step, "choice"), number(step, "now")))
            }
            "board" => self.room(step).board(),
            "player" => {
                let pid = (step.get("pid") != Some(&Value::Null)).then(|| id(&self.pids, "pid"));
                self.room(step).player_view(pid.as_deref(), number(step, "now"))
            }
            "host" => self.room(step).host_view(number(step, "now")),
            "page" => Value::text(live_page(&id(&self.tokens, "token"), text(step, "nonce"))),
            op => panic!("{op}"),
        }
    }
}

#[test]
fn every_recorded_call() {
    let fixture = include_str!("fixtures/live_quiz.jsonl");
    let mut checked = 0;
    for line in fixture.lines() {
        let case = Value::parse(line).expect("a JSON line");
        let (mut game, mut random) = (Game::default(), Counted(0));
        for (i, step) in list(&case, "steps").iter().enumerate() {
            let got = game.call(step, &mut random);
            assert_eq!(got.write(), step.get("out").expect("out").write(), "{}: step {i} ({})", text(&case, "name"), text(step, "op"));
            checked += 1;
        }
    }
    assert!(checked > 200, "{checked}");
}
