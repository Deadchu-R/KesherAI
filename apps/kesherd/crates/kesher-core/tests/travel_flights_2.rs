//! Ordered JSON identity with the TypeScript flight-price service and its caches.

use std::cell::{Cell, RefCell};
use std::collections::BTreeSet;

use kesher_core::json::Value;
use kesher_core::travel_flights::{
    AnywhereCity, Fare, FlightsError, HttpFetch, HttpReply, MonthQuery, RateLimitedError, FLIGHTS_TTL_MS,
};
use kesher_core::travel_flights_2::{
    may_leave, may_return, next_month, parse_ecb, CacheFile, DateLimits, EcbRates, FlightPriceStore,
    FlightPrices, FlightPricesQuery, FlightPricesService, GridDates, GridQuery, PriceError,
    ECB_STALE_MAX_MS, ECB_TTL_MS, ECB_URL, FLIGHTS_CACHE_MAX,
};

fn obj<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.into(), v)).collect())
}

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap()
}

fn optional<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    optional(v, key).unwrap()
}

fn num(v: &Value, key: &str) -> f64 {
    get(v, key).as_f64().unwrap()
}

fn fares(items: &[Fare]) -> Value {
    Value::Arr(items.iter().map(Fare::to_value).collect())
}

fn outcome(result: Result<Value, PriceError>) -> Value {
    match result {
        Ok(value) => value,
        Err(error) => {
            let mut fields = Vec::new();
            if let Some(code) = error.code() {
                fields.push(("code".into(), Value::text(code)));
            }
            fields.push(("message".into(), Value::text(error.message())));
            if let PriceError::Travel(FlightsError::RateLimited(wait)) = error {
                fields.push(("retryAfterMs".into(), Value::number(wait.retry_after_ms)));
            }
            Value::Obj(fields)
        }
    }
}

#[derive(Default)]
struct MemoryFile(RefCell<Option<String>>);

impl CacheFile for MemoryFile {
    fn read(&self) -> Option<String> {
        self.0.borrow().clone()
    }

    fn replace(&self, text: &str, mode: u32) {
        assert_eq!(mode, 0o600);
        self.0.replace(Some(text.into()));
    }
}

struct FakeHttp<'a> {
    body: &'a str,
    fail: Cell<bool>,
    calls: RefCell<Vec<Value>>,
}

impl<'a> FakeHttp<'a> {
    fn new(body: &'a str) -> Self {
        Self { body, fail: Cell::new(false), calls: RefCell::default() }
    }
}

impl HttpFetch for FakeHttp<'_> {
    fn get(&self, url: &str, headers: &[(&str, &str)]) -> Result<HttpReply, String> {
        assert_eq!(headers.len(), 1);
        let (name, accept) = headers[0];
        assert_eq!(name, "Accept");
        self.calls.borrow_mut().push(obj([("url", Value::text(url)), ("accept", Value::text(accept))]));
        Ok(HttpReply {
            status: if self.fail.get() { 503 } else { 200 },
            retry_after: None,
            body: Some(self.body.into()),
        })
    }
}

fn month_query(v: &Value) -> MonthQuery {
    MonthQuery {
        from: text(v, "from").into(),
        to: text(v, "to").into(),
        month: text(v, "month").into(),
        return_month: optional(v, "returnMonth").map(str::to_owned),
        currency: text(v, "currency").into(),
    }
}

fn date_limits(v: &Value) -> DateLimits {
    DateLimits {
        earliest: optional(v, "earliest").map(str::to_owned),
        latest: optional(v, "latest").map(str::to_owned),
        latest_return: optional(v, "latestReturn").map(str::to_owned),
    }
}

struct StoreSource {
    count: Cell<u32>,
    cooldown: bool,
}

impl FlightPrices for StoreSource {
    fn month(&self, _: &MonthQuery) -> Result<Vec<Fare>, PriceError> {
        let count = self.count.get() + 1;
        self.count.set(count);
        if self.cooldown && count == 2 {
            return Err(PriceError::Travel(FlightsError::RateLimited(RateLimitedError { retry_after_ms: 1500.0 })));
        }
        Ok(vec![])
    }
}

fn store_case(input: &Value) -> Value {
    let q = month_query(get(input, "q"));
    let time = Cell::new(num(input, "now"));
    let clock = || time.get();
    let cooldown = text(input, "mode") == "cooldown";
    let source = StoreSource { count: Cell::new(0), cooldown };
    let file = MemoryFile::default();
    let mut store = FlightPriceStore::new(Some(&file), &clock);
    if !cooldown {
        for i in 0..=FLIGHTS_CACHE_MAX {
            time.set(time.get() + 1.0);
            store.month(&source, &MonthQuery { to: i.to_string(), ..q.clone() }).unwrap();
        }
        let stored = Value::parse(&file.read().unwrap()).unwrap();
        let Value::Obj(entries) = get(&stored, "entries") else { panic!("cache entries") };
        return obj([
            ("count", Value::number(source.count.get().into())),
            ("size", Value::number(entries.len() as f64)),
            ("first", Value::text(&entries.first().unwrap().0)),
            ("last", Value::text(&entries.last().unwrap().0)),
        ]);
    }
    let entry = obj([("at", Value::number(time.get())), ("fares", Value::Arr(vec![]))]);
    let invalid = obj([("v", Value::text("1")), ("entries", Value::Obj(vec![(FlightPriceStore::key(&q), entry)]))]);
    file.replace(&invalid.write(), 0o600);
    let mut results = vec![store.month(&source, &q).unwrap().to_value()];
    let mut store = FlightPriceStore::new(Some(&file), &clock);
    time.set(time.get() + FLIGHTS_TTL_MS - 1.0);
    results.push(store.month(&source, &q).unwrap().to_value());
    time.set(time.get() + 1.0);
    results.push(store.month(&source, &q).unwrap().to_value());
    let cooldown = store.cooldown_left();
    let miss = outcome(store.month(&source, &MonthQuery { currency: "EUR".into(), ..q.clone() }).map(|r| r.to_value()));
    time.set(time.get() + 1500.0);
    results.push(store.month(&source, &q).unwrap().to_value());
    obj([
        ("results", Value::Arr(results)), ("cooldown", Value::number(cooldown)),
        ("miss", miss), ("count", Value::number(source.count.get().into())),
    ])
}

fn ecb_case(input: &Value) -> Value {
    let now = num(input, "now");
    let time = Cell::new(now);
    let clock = || time.get();
    let http = FakeHttp::new(text(input, "body"));
    let file = MemoryFile::default();
    file.replace(r#"{"date":"2033-05-20","fetchedAt":"wrong type","rates":{"USD":2,"ILS":10}}"#, 0o600);
    let mut rates = EcbRates::new(&http, Some(&file), &clock);
    let mut results = vec![rates.usd_to("USD"), rates.usd_to("ils")];
    let mut rates = EcbRates::new(&http, Some(&file), &clock);
    http.fail.set(true);
    time.set(now + ECB_TTL_MS - 1.0);
    results.extend([rates.usd_to("EUR"), rates.usd_to("שלום")]);
    time.set(now + ECB_TTL_MS);
    results.push(rates.usd_to("ILS"));
    time.set(now + ECB_STALE_MAX_MS);
    results.push(rates.usd_to("ILS"));
    obj([
        ("results", Value::Arr(results.into_iter().map(|r| r.unwrap().unwrap_or(Value::Null)).collect())),
        ("calls", Value::Arr(http.calls.into_inner())),
    ])
}

struct ServiceSource<'a> {
    mode: &'a str,
    from: &'a str,
    month: &'a str,
    fare: Fare,
    calls: RefCell<Vec<Value>>,
}

impl ServiceSource<'_> {
    fn record(&self, method: &str, q: &MonthQuery) {
        let mut fields = vec![
            ("from".into(), Value::text(&q.from)),
            ("to".into(), Value::text(&q.to)),
            ("month".into(), Value::text(&q.month)),
        ];
        if let Some(back) = &q.return_month {
            fields.push(("returnMonth".into(), Value::text(back)));
        }
        fields.push(("currency".into(), Value::text(&q.currency)));
        self.calls.borrow_mut().push(obj([(method, Value::Obj(fields))]));
    }
}

impl FlightPrices for ServiceSource<'_> {
    fn month(&self, q: &MonthQuery) -> Result<Vec<Fare>, PriceError> {
        self.record("month", q);
        if self.mode == "failure" || (self.mode == "hub" && q.from == "XHH" && q.month != self.month) {
            return Err(PriceError::Other("fake failure".into()));
        }
        if self.mode == "hub" && q.to == "XHH" {
            return Ok(vec![Fare { price: 14.0, destination: "XHH".into(), ..self.fare.clone() }]);
        }
        if self.mode == "hub" && q.from == "XHH" {
            return Ok(vec![Fare {
                price: 15.0, origin: "XHH".into(), depart_at: format!("{}T20:00:00Z", self.fare.date),
                ..self.fare.clone()
            }]);
        }
        if q.from != self.from || (self.mode == "next" && q.month == self.month)
            || (self.mode == "grid-search" && q.return_month.is_none())
        {
            return Ok(vec![]);
        }
        Ok(vec![self.fare.clone()])
    }

    fn pairs(&self, q: &MonthQuery) -> Option<Result<Vec<Fare>, PriceError>> {
        self.supports_pairs().then(|| {
            self.record("pairs", q);
            Ok(vec![self.fare.clone()])
        })
    }

    fn supports_pairs(&self) -> bool {
        matches!(self.mode, "grid" | "grid-search" | "exact")
    }

    fn supports_anywhere(&self) -> bool {
        self.mode == "anywhere"
    }

    fn anywhere(&self, from: &str, month: Option<&str>, currency: &str) -> Result<Vec<AnywhereCity>, PriceError> {
        let mut fields = vec![("from".into(), Value::text(from))];
        if let Some(month) = month {
            fields.push(("month".into(), Value::text(month)));
        }
        fields.push(("currency".into(), Value::text(currency)));
        self.calls.borrow_mut().push(obj([("anywhere", Value::Obj(fields))]));
        Ok(vec![])
    }
}

fn service_case(input: &Value) -> Value {
    let mode = text(input, "mode");
    let q = get(input, "q");
    let now = num(input, "now");
    let clock = || now;
    let http = FakeHttp::new(text(input, "body"));
    let (from, to, month) = (text(q, "from"), text(q, "to"), text(q, "month"));
    let (depart, back, currency2) = (optional(q, "depart"), optional(q, "back"), optional(q, "currency2"));
    let limits = q.get("limits").map(date_limits);
    let source = ServiceSource { mode, from, month, fare: Fare::from_value(get(input, "fare")), calls: RefCell::default() };
    let access = || (mode != "no-key").then_some(&source as &dyn FlightPrices);
    let mut service = FlightPricesService::new(&access, FlightPriceStore::new(None, &clock), EcbRates::new(&http, None, &clock), &clock);
    let has_key = service.has_key();
    let result = match mode {
        "anywhere" | "unsupported" => service.anywhere(from, Some(month), currency2),
        "exact" => (|| {
            let first = service.exact(from, to, depart.unwrap(), back)?;
            let second = service.exact(from, to, depart.unwrap(), back)?;
            Ok(Value::Arr(vec![fares(&first), fares(&second)]))
        })(),
        "grid" => service.grid(&GridQuery {
            from, to, currency2, limits: limits.as_ref(),
            dates: GridDates::Around { depart: depart.unwrap(), back: back.unwrap(), spread: Some(1.0) },
        }, vec![]),
        _ => service.search(&FlightPricesQuery {
            from: from.into(), to: to.into(), month: month.into(),
            return_month: optional(q, "returnMonth").map(str::to_owned),
            currency2: currency2.map(str::to_owned),
            hubs: match q.get("hubs") {
                Some(Value::Arr(items)) => items.iter().map(|v| v.as_str().unwrap().into()).collect(),
                _ => vec![],
            },
            depart: depart.map(str::to_owned), back: back.map(str::to_owned),
            spread_days: q.get("spreadDays").and_then(Value::as_f64), limits,
        }),
    };
    obj([
        ("hasKey", Value::Bool(has_key)), ("result", outcome(result)),
        ("calls", Value::Arr(source.calls.into_inner())), ("httpCalls", Value::Arr(http.calls.into_inner())),
    ])
}

#[test]
fn same_as_typescript() {
    let mut seen = BTreeSet::new();
    let mut differences = Vec::new();
    for line in include_str!("fixtures/travel_flights_2.jsonl").lines() {
        assert!(line.chars().count() <= 2000);
        let case = Value::parse(line).unwrap();
        let name = text(&case, "fn");
        let input = get(&case, "in");
        let limits = input.get("limits").map(date_limits);
        let got = match name {
            "constants" => obj([
                ("FLIGHTS_CACHE_MAX", Value::number(FLIGHTS_CACHE_MAX as f64)), ("ECB_URL", Value::text(ECB_URL)),
                ("ECB_TTL_MS", Value::number(ECB_TTL_MS)), ("ECB_STALE_MAX_MS", Value::number(ECB_STALE_MAX_MS)),
            ]),
            "parseEcb" => parse_ecb(text(input, "xml"), num(input, "now")).unwrap_or(Value::Null),
            "mayLeave" => Value::Bool(may_leave(text(input, "date"), limits.as_ref())),
            "mayReturn" => Value::Bool(may_return(optional(input, "date"), limits.as_ref())),
            "nextMonth" => Value::text(next_month(input.as_str().unwrap())),
            "FlightPriceStore.key" => Value::text(FlightPriceStore::key(&month_query(input))),
            "FlightPriceStore" => store_case(input),
            "EcbRates" => ecb_case(input),
            "FlightPricesService" => service_case(input),
            _ => panic!("unknown fixture case {name}"),
        };
        let got = got.write();
        let expected = get(&case, "out").write();
        if got != expected {
            differences.push(format!("{name}: {}\nRust: {got}\nTypeScript: {expected}", input.write()));
        }
        seen.insert(name.to_owned());
    }
    assert_eq!(seen.len(), 9);
    assert!(differences.is_empty(), "{}", differences.join("\n\n"));
}
