//! R161: the "best option" runner, with a made-up flight search and weather.

use std::sync::atomic::AtomicBool;

use kesher_core::json::Value;
use kesher_core::travel_best_run::{best_trips, clean_best_body, run_best, FlightSearch, SearchOutput, TripForecast};
use kesher_core::travel_rank::WeatherSummary;

fn json(text: &str) -> Value {
    Value::parse(text).unwrap()
}

#[test]
fn the_body_is_checked_as_in_typescript() {
    let q = clean_best_body(&json(r#"{"from":"tlv","adults":"2.5","sources":["a",1,"b"],"options":[{"to":"ath","depart":"2026-02-30","city":" אתונה <x>! "},{"to":"ROM","depart":"2026-03-01","return":""}]}"#)).unwrap();
    assert_eq!((q.from.as_deref(), q.adults, q.sources.len(), q.options[0].to.as_str(), q.options[0].city.as_deref()), (Some("TLV"), 3, 2, "ATH", Some("אתונה x")));
    assert_eq!(clean_best_body(&json(r#"{"options":[]}"#)).unwrap_err(), "Pick 2 to 6 trips to compare.");
    for bad in [r#""depart":"2026-13-01""#, r#""depart":"2026-03-05","return":"2026-03-01""#, r#""depart":"2026-03-05","return":null"#] {
        let body = format!(r#"{{"options":[{{"to":"ATH",{bad}}},{{"to":"ROM","depart":"2026-03-01"}}]}}"#);
        assert!(clean_best_body(&json(&body)).unwrap_err().starts_with("Each trip needs"), "{bad}");
    }
    let trips = best_trips(&json(r#"[" ath ","ATH","rom",5]"#), &json(r#"[{"depart":"2026-03-01"},7]"#));
    assert_eq!(trips.len(), 4);
    assert_eq!(trips[1], json(r#"{"to":"ATH"}"#));
}

struct Search(Vec<Result<SearchOutput, String>>);

impl FlightSearch for Search {
    fn search(&mut self, _: &Value, _: &AtomicBool) -> Result<SearchOutput, String> {
        self.0.remove(0)
    }
}

struct Forecast(Vec<(String, String)>);

impl TripForecast for Forecast {
    fn forecast(&mut self, _: &str, _: Option<&str>, start: &str, end: &str) -> Option<WeatherSummary> {
        self.0.push((start.into(), end.into()));
        None
    }
}

#[test]
fn a_failed_search_and_an_empty_one_are_reported() {
    let q = clean_best_body(&json(r#"{"options":[{"to":"ATH","depart":"2026-02-30"},{"to":"ROM","depart":"2026-03-01","return":"2026-03-04"},{"to":"PAR","depart":"2026-03-01"}]}"#)).unwrap();
    let answer = |output: &str| Ok(SearchOutput { output: output.into(), surface: None });
    let mut search = Search(vec![Err("x".into()), answer("Error:  no key "), answer("nothing")]);
    let mut forecast = Forecast(Vec::new());
    let result = run_best(&q, &mut search, Some(&mut forecast), &AtomicBool::new(false));
    assert_eq!(result.errors, ["ATH 2026-02-30: the search failed.", "ROM 2026-03-01: no key", "PAR 2026-03-01: no flights found"]);
    assert_eq!(forecast.0[0], ("2026-02-30".to_string(), "2026-03-08".to_string()));
    assert_eq!((result.options.len(), result.weather_credit.as_str()), (3, "Weather data by Open-Meteo.com"));
    assert!(run_best(&q, &mut Search(Vec::new()), None, &AtomicBool::new(true)).options.is_empty());
}
