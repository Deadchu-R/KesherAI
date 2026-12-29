//! travel_rank.rs against the TypeScript (packages/core/src/travel-rank.identity.test.ts writes the fixture).

mod golden;

use kesher_core::json::Value;
use kesher_core::travel_rank::*;

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => &[],
    }
}

fn strings(v: &[String]) -> Value {
    Value::Arr(v.iter().map(Value::text).collect())
}

fn put(members: &mut Vec<(String, Value)>, key: &str, value: Option<Value>) {
    if let Some(v) = value {
        members.push((key.to_string(), v));
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn n(x: f64) -> Value {
    Value::number(x)
}

fn axes_input(v: &Value) -> GridAxesInput {
    let today = text(v, "today").unwrap();
    match text(v, "month") {
        Some(month) => GridAxesInput::Month { month, return_month: text(v, "returnMonth").unwrap(), today },
        None => GridAxesInput::Around { depart: text(v, "depart").unwrap(), back: text(v, "back").unwrap(), spread: num(v, "spread").unwrap(), today },
    }
}

fn axes_value(a: &GridAxes) -> Value {
    obj(vec![("mode", Value::text(a.mode.as_str())), ("departDates", strings(&a.depart_dates)), ("returnDates", strings(&a.return_dates))])
}

fn axes_from(v: &Value) -> GridAxes {
    let list = |k: &str| items(v.get(k).unwrap()).iter().map(|d| d.as_str().unwrap().to_string()).collect();
    GridAxes { mode: if text(v, "mode").unwrap() == "month" { GridMode::Month } else { GridMode::Around }, depart_dates: list("departDates"), return_dates: list("returnDates") }
}

fn cell_members(c: &GridCell) -> Vec<(String, Value)> {
    let mut m = vec![("price".to_string(), n(c.price)), ("source".to_string(), Value::text(&c.source))];
    put(&mut m, "transfers", c.transfers.map(n));
    put(&mut m, "airline", c.airline.as_deref().map(Value::text));
    put(&mut m, "url", c.url.as_deref().map(Value::text));
    m
}

fn pair(v: &Value) -> Chosen {
    Chosen { depart: text(v, "depart").unwrap(), back: text(v, "back").unwrap() }
}

fn grid_value(g: &FlightGrid) -> Value {
    let mut m = vec![("mode".to_string(), Value::text(g.axes.mode.as_str())), ("departDates".to_string(), strings(&g.axes.depart_dates)), ("returnDates".to_string(), strings(&g.axes.return_dates))];
    m.push(("cells".to_string(), Value::Obj(g.cells.iter().map(|(k, c)| (k.clone(), Value::Obj(cell_members(c)))).collect())));
    m.push(("sources".to_string(), strings(&g.sources)));
    put(&mut m, "chosen", g.chosen.as_ref().map(|c| obj(vec![("depart", Value::text(&c.depart)), ("back", Value::text(&c.back))])));
    Value::Obj(m)
}

fn entry(v: &Value) -> GridEntry {
    GridEntry {
        depart: text(v, "depart").unwrap(),
        back: text(v, "back").unwrap(),
        cell: GridCell { price: num(v, "price").unwrap(), source: text(v, "source").unwrap(), transfers: num(v, "transfers"), airline: text(v, "airline"), url: text(v, "url") },
    }
}

fn best_input(v: &Value) -> BestInput {
    BestInput {
        to: text(v, "to").unwrap(),
        depart: text(v, "depart").unwrap(),
        return_: text(v, "return"),
        city: text(v, "city"),
        price: v.get("price").map(|p| BestPrice { amount: num(p, "amount").unwrap(), currency: text(p, "currency").unwrap(), ils: num(p, "ils") }),
        minutes: num(v, "minutes"),
        stops: num(v, "stops"),
        airline: text(v, "airline"),
        weather: v.get("weather").map(|w| WeatherSummary { kind: text(w, "kind").unwrap(), score: num(w, "score").unwrap(), temp_max: num(w, "tempMax").unwrap(), rainy_days: num(w, "rainyDays").unwrap(), days: num(w, "days").unwrap() }),
    }
}

fn input_members(i: &BestInput) -> Vec<(String, Value)> {
    let mut m = vec![("to".to_string(), Value::text(&i.to)), ("depart".to_string(), Value::text(&i.depart))];
    put(&mut m, "return", i.return_.as_deref().map(Value::text));
    put(&mut m, "city", i.city.as_deref().map(Value::text));
    put(
        &mut m,
        "price",
        i.price.as_ref().map(|p| {
            let mut pm = vec![("amount", n(p.amount)), ("currency", Value::text(&p.currency))];
            if let Some(ils) = p.ils {
                pm.push(("ils", n(ils)));
            }
            obj(pm)
        }),
    );
    put(&mut m, "minutes", i.minutes.map(n));
    put(&mut m, "stops", i.stops.map(n));
    put(&mut m, "airline", i.airline.as_deref().map(Value::text));
    put(&mut m, "weather", i.weather.as_ref().map(|w| obj(vec![("kind", Value::text(&w.kind)), ("score", n(w.score)), ("tempMax", n(w.temp_max)), ("rainyDays", n(w.rainy_days)), ("days", n(w.days))])));
    m
}

fn ranked_value(o: &BestRanked) -> Value {
    let mut m = input_members(&o.input);
    m.push(("rank".to_string(), n(o.rank as f64)));
    m.push(("score".to_string(), n(o.score)));
    m.push(("reasons".to_string(), Value::Arr(o.reasons.iter().map(|r| Value::text(r.as_str())).collect())));
    put(&mut m, "overCheapest", o.over_cheapest.map(n));
    Value::Obj(m)
}

fn ranked_from(v: &Value) -> BestRanked {
    // The reasons are not read back: the text is made from what `rank_best` gave, so they are mapped by name.
    let reasons = items(v.get("reasons").unwrap())
        .iter()
        .map(|r| {
            [BestReason::Cheapest, BestReason::Fastest, BestReason::FewestStops, BestReason::BestWeather, BestReason::Rainy, BestReason::NoPrice, BestReason::WeatherUnknown]
                .into_iter()
                .find(|x| Some(x.as_str()) == r.as_str())
                .unwrap()
        })
        .collect();
    BestRanked { input: best_input(v), rank: num(v, "rank").unwrap() as usize, score: num(v, "score").unwrap(), reasons, over_cheapest: num(v, "overCheapest") }
}

#[test]
fn same_as_typescript() {
    for (line, case) in golden::cases("travel_rank") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "consts" => obj(vec![("days", n(GRID_MAX_DAYS as f64)), ("spread", n(GRID_MAX_SPREAD as f64)), ("options", n(BEST_MAX_OPTIONS as f64))]),
            "addDays" => add_days(input.get("date").and_then(Value::as_str).unwrap(), num(input, "days").unwrap() as i64).map_or(Value::Null, Value::Str),
            "gridAxes" => grid_axes(&axes_input(input)).map_or(Value::Null, |a| axes_value(&a)),
            "buildGrid" => {
                let list: Vec<GridEntry> = items(input.get("entries").unwrap()).iter().map(entry).collect();
                grid_value(&build_grid(&axes_from(input.get("axes").unwrap()), &list, input.get("chosen").map(pair)))
            }
            "gridKey" => Value::text(grid_key(&text(input, "depart").unwrap(), &text(input, "back").unwrap())),
            "monthsOf" => strings(&months_of(&items(input).iter().map(|d| d.as_str().unwrap().to_string()).collect::<Vec<_>>())),
            "rankBest" => {
                let list: Vec<BestInput> = items(input).iter().map(best_input).collect();
                Value::Arr(rank_best(&list).iter().map(ranked_value).collect())
            }
            "bestText" => {
                let result = BestResult {
                    options: items(input.get("options").unwrap()).iter().map(ranked_from).collect(),
                    errors: items(input.get("errors").unwrap()).iter().map(|e| e.as_str().unwrap().to_string()).collect(),
                    weather_credit: text(input, "weatherCredit").unwrap(),
                };
                Value::text(best_text(&result))
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, out, "{line}");
    }
}
