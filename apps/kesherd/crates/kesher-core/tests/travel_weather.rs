//! SD6.4: the trip weather, the multi-airport cities and the airline names give what the TypeScript gives
//! (tools/identity/fixtures/travel-weather.ts writes the fixture; made-up answers only).

mod golden;

use kesher_core::json::Value;
use kesher_core::travel_weather as t;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => panic!("not a list"),
    }
}

fn text(v: &Value) -> &str {
    v.as_str().expect("text")
}

fn of<'a>(v: &'a Value, k: &str) -> &'a Value {
    v.get(k).unwrap_or_else(|| panic!("no {k}"))
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn day(v: &Value) -> t::DayWeather {
    t::DayWeather { tmax: of(v, "tmax").as_f64().unwrap(), rain: of(v, "rain").as_f64().unwrap() }
}

fn step(weather: &mut t::TripWeather, s: &Value) -> Value {
    let mut answers = items(of(s, "answers")).iter();
    let mut asked = Vec::new();
    let mut get = |url: &str| {
        asked.push(Value::text(url));
        let a = items(answers.next().expect("an answer"));
        Ok((a[0].as_f64().unwrap() as u16, text(&a[1]).to_string()))
    };
    let now = of(s, "now").as_f64().unwrap();
    let args = items(of(s, "args"));
    let got = if text(of(s, "op")) == "place" {
        weather.place(text(&args[0]), args[1].as_str(), &|| now, &mut get)
    } else {
        let at = |k| of(&args[0], k).as_f64().unwrap();
        weather.for_trip(at("lat"), at("lon"), text(&args[1]), text(&args[2]), &|| now, &mut get)
    };
    let out = got.map_or_else(|e| obj(vec![("error", Value::text(e))]), |v| v.unwrap_or(Value::Null));
    obj(vec![("asked", Value::Arr(asked)), ("out", out)])
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let mut weather = t::TripWeather::default();
    let mut checked = 0;
    for (line, case) in golden::cases("travel-weather") {
        let input = of(&case, "in");
        let want = of(&case, "out");
        let got = match text(of(&case, "fn")) {
            "cities" => Value::Arr(
                t::METRO_CITIES.iter().map(|c| Value::Arr(vec![Value::text(c.0), Value::text(c.1), Value::Arr(c.2.iter().map(|a| Value::text(*a)).collect())])).collect(),
            ),
            "metro" => t::metro_of(text(input)).map_or(Value::Null, |c| Value::text(c.0)),
            "search" => Value::text(t::search_code(text(&items(input)[0]), items(input)[1] == Value::Bool(true))),
            "israeli" => Value::Bool(t::is_israeli(text(input))),
            "name" => Value::text(t::airline_name(text(&items(input)[0]), items(input)[1].as_str())),
            "day" => Value::number(t::day_score(day(input))),
            "score" => {
                let days: Vec<_> = items(of(input, "days")).iter().map(day).collect();
                t::weather_score(&days, "climate", of(input, "years").as_f64().unwrap()).unwrap_or(Value::Null)
            }
            "plan" => {
                let a = items(input);
                let plan = t::weather_plan(text(&a[0]), text(&a[1]), text(&a[2])).expect("a plan");
                let ranges = plan.ranges.iter().map(|(a, b)| Value::Arr(vec![Value::text(a.as_str()), Value::text(b.as_str())])).collect();
                obj(vec![("kind", Value::text(plan.kind)), ("ranges", Value::Arr(ranges))])
            }
            "daily" => Value::Arr(t::parse_daily(input).iter().map(|d| obj(vec![("tmax", Value::number(d.tmax)), ("rain", Value::number(d.rain))])).collect()),
            "step" => step(&mut weather, input),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 200, "{checked}");
}
