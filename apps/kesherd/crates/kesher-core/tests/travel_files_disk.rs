//! Integration tests for `travel_files_disk` (`DiskRateFile` and `DiskCacheFile`).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use kesher_base::json::Value;
use kesher_core::travel_files_disk::{DiskCacheFile, DiskRateFile};
use kesher_core::travel_flights::{Fare, FlightsError, HttpFetch, HttpReply, MonthQuery};
use kesher_core::travel_flights_2::{CacheFile, EcbRates, FlightPriceStore, FlightPrices, PriceError};
use kesher_core::travel_ils::{IlsRates, RateFile, RateSource};

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
        let path = std::env::temp_dir().join(format!(
            "kesher-travel-files-disk-{label}-{}-{nanos}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&path).expect("create temp dir");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn names_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .expect("read dir")
        .map(|e| e.expect("dir entry").file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

struct StubRateSource(Option<Value>);

impl RateSource for StubRateSource {
    fn get_json(&self, _url: &str, _accept: &str, _timeout_ms: u64) -> Option<Value> {
        self.0.clone()
    }
}

struct StubPrices;

impl FlightPrices for StubPrices {
    fn month(&self, _query: &MonthQuery) -> Result<Vec<Fare>, PriceError> {
        Ok(vec![Fare {
            date: "2027-03-12".into(),
            depart_at: "2027-03-12T06:10:00+02:00".into(),
            return_date: None,
            return_at: None,
            price: 123.0,
            airline: "LY".into(),
            flight_number: "381".into(),
            transfers: 0,
            return_transfers: None,
            minutes: Some(210.0),
            origin: "TLV".into(),
            destination: "FCO".into(),
            url: Some("https://example.invalid/fare".into()),
        }])
    }
}

struct StubHttp(Option<String>);

impl HttpFetch for StubHttp {
    fn get(&self, _url: &str, _headers: &[(&str, &str)]) -> Result<HttpReply, FlightsError> {
        match &self.0 {
            Some(body) => Ok(HttpReply { status: 200, retry_after: None, body: Some(body.clone()) }),
            None => Ok(HttpReply { status: 503, retry_after: None, body: None }),
        }
    }
}

#[test]
fn missing_file_returns_none() {
    let dir = TempDir::new("missing");
    let rate = DiskRateFile::new(dir.path().join("boi-rates.json"));
    let cache = DiskCacheFile::new(dir.path().join("flight-cache.json"));
    let nested_rate = DiskRateFile::new(dir.path().join("absent").join("boi-rates.json"));
    let nested_cache = DiskCacheFile::new(dir.path().join("absent").join("flight-cache.json"));

    assert_eq!(rate.read(), None);
    assert_eq!(cache.read(), None);
    assert_eq!(nested_rate.read(), None);
    assert_eq!(nested_cache.read(), None);
}

#[test]
fn write_then_read_and_overwrite_leave_no_tmp_files() {
    let dir = TempDir::new("roundtrip");
    let rate_path = dir.path().join("rates.json");
    let cache_path = dir.path().join("cache.json");
    let rate = DiskRateFile::new(&rate_path);
    let cache = DiskCacheFile::new(&cache_path);

    rate.write(r#"{"date":"2026-11-28","fetchedAt":1000,"rates":{"USD":3.5}}"#);
    assert_eq!(rate.read().as_deref(), Some(r#"{"date":"2026-11-28","fetchedAt":1000,"rates":{"USD":3.5}}"#));
    rate.write(r#"{"date":"2026-11-29","fetchedAt":2000,"rates":{"USD":3.6}}"#);
    assert_eq!(rate.read().as_deref(), Some(r#"{"date":"2026-11-29","fetchedAt":2000,"rates":{"USD":3.6}}"#));

    cache.replace(r#"{"v":1,"entries":{}}"#, 0o600);
    assert_eq!(cache.read().as_deref(), Some(r#"{"v":1,"entries":{}}"#));
    cache.replace(r#"{"v":1,"entries":{"A":{}}}"#, 0o640);
    assert_eq!(cache.read().as_deref(), Some(r#"{"v":1,"entries":{"A":{}}}"#));

    assert_eq!(rate.path(), rate_path.as_path());
    assert_eq!(cache.path(), cache_path.as_path());
    assert_eq!(names_in(dir.path()), vec!["cache.json", "rates.json"]);

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&rate_path).unwrap().permissions().mode() & 0o077, 0);
        assert_eq!(fs::metadata(&cache_path).unwrap().permissions().mode() & 0o027, 0);
    }
}

#[test]
fn hebrew_text_is_preserved_byte_for_byte() {
    let dir = TempDir::new("hebrew");
    let text = r#"{"route":"תל אביב — רומא","note":"מחיר לדוגמה: ₪1,234 (כולל כבודה)","fetchedAt":1000,"rates":{"EUR":4.0}}"#;

    let rate = DiskRateFile::new(dir.path().join("rates-he.json"));
    rate.write(text);
    assert_eq!(rate.read().as_deref(), Some(text));
    assert_eq!(fs::read(rate.path()).unwrap(), text.as_bytes());

    let cache = DiskCacheFile::new(dir.path().join("cache-he.json"));
    cache.replace(text, 0o600);
    assert_eq!(cache.read().as_deref(), Some(text));
    assert_eq!(fs::read(cache.path()).unwrap(), text.as_bytes());
}

#[test]
fn broken_file_behaviour() {
    let dir = TempDir::new("broken");
    let bad_utf8 = dir.path().join("bad-utf8.json");
    fs::write(&bad_utf8, [0xff, 0xfe, 0x00, 0x7b]).unwrap();
    assert_eq!(DiskRateFile::new(&bad_utf8).read(), None);
    assert_eq!(DiskCacheFile::new(&bad_utf8).read(), None);

    let bad_json_rate = dir.path().join("bad-rate.json");
    fs::write(&bad_json_rate, "{not valid json").unwrap();
    assert_eq!(DiskRateFile::new(&bad_json_rate).read().as_deref(), Some("{not valid json"));
    let mut ils = IlsRates::new(Box::new(StubRateSource(None)), Some(Box::new(DiskRateFile::new(&bad_json_rate))), Box::new(|| 1_000.0));
    assert_eq!(ils.current(), None);

    let bad_json_cache = dir.path().join("bad-cache.json");
    fs::write(&bad_json_cache, "{not valid json").unwrap();
    let cache = DiskCacheFile::new(&bad_json_cache);
    assert_eq!(cache.read().as_deref(), Some("{not valid json"));
    let now = || 1_000.0;
    let query = MonthQuery { from: "TLV".into(), to: "FCO".into(), month: "2027-03".into(), return_month: None, currency: "USD".into() };
    let mut store = FlightPriceStore::new(Some(&cache), &now);
    assert!(matches!(store.month(&StubPrices, &query), Err(PriceError::InvalidCache)));
    let http = StubHttp(None);
    let mut ecb = EcbRates::new(&http, Some(&cache), &now);
    assert!(matches!(ecb.usd_to("ILS"), Err(PriceError::InvalidCache)));
}

#[test]
fn failed_write_leaves_old_file_whole() {
    let dir = TempDir::new("failed-write");
    let original_rate = r#"{"date":"2026-11-28","fetchedAt":1000,"rates":{"USD":3.5}}"#;
    let original_cache = r#"{"v":1,"entries":{"TLV|FCO|2027-03|-|USD":{"at":1000,"fares":[]}}}"#;

    // Missing parent directory: writes are silently ignored and nothing is created.
    let missing_parent = dir.path().join("no-such-dir");
    DiskRateFile::new(missing_parent.join("rates.json")).write(original_rate);
    DiskCacheFile::new(missing_parent.join("cache.json")).replace(original_cache, 0o600);
    assert!(!missing_parent.exists());

    // Target path is a directory: atomic rename fails, directory stays and temp files are removed.
    let target_dir = dir.path().join("occupied-dir");
    fs::create_dir(&target_dir).unwrap();
    DiskRateFile::new(&target_dir).write(original_rate);
    DiskCacheFile::new(&target_dir).replace(original_cache, 0o600);
    assert!(target_dir.is_dir());

    // Existing files remain intact when replacement fails.
    let rate_path = dir.path().join("rates.json");
    let cache_path = dir.path().join("cache.json");
    let rate = DiskRateFile::new(&rate_path);
    let cache = DiskCacheFile::new(&cache_path);
    rate.write(original_rate);
    cache.replace(original_cache, 0o600);

    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let lock_rate = fs::OpenOptions::new().read(true).share_mode(0).open(&rate_path).unwrap();
        rate.write(r#"{"corrupted":true}"#);
        drop(lock_rate);
        let lock_cache = fs::OpenOptions::new().read(true).share_mode(0).open(&cache_path).unwrap();
        cache.replace(r#"{"corrupted":true}"#, 0o600);
        drop(lock_cache);
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let saved = fs::metadata(dir.path()).unwrap().permissions();
        let mut readonly = saved.clone();
        readonly.set_mode(0o555);
        fs::set_permissions(dir.path(), readonly).unwrap();
        rate.write(r#"{"corrupted":true}"#);
        cache.replace(r#"{"corrupted":true}"#, 0o600);
        fs::set_permissions(dir.path(), saved).unwrap();
    }

    assert_eq!(rate.read().as_deref(), Some(original_rate));
    assert_eq!(cache.read().as_deref(), Some(original_cache));
    assert_eq!(names_in(dir.path()), vec!["cache.json", "occupied-dir", "rates.json"]);
}

#[test]
fn persists_through_ils_rates_flight_store_and_ecb_rates() {
    let dir = TempDir::new("services");
    let rate_path = dir.path().join("boi-rates.json");
    let cache_path = dir.path().join("flight-cache.json");
    let ecb_path = dir.path().join("ecb-rates.json");

    let boi = Value::parse(r#"{"exchangeRates":[{"key":"USD","currentExchangeRate":3.5,"unit":1,"lastUpdate":"2026-11-28T00:00:00"}]}"#).unwrap();
    let mut ils = IlsRates::new(Box::new(StubRateSource(Some(boi))), Some(Box::new(DiskRateFile::new(&rate_path))), Box::new(|| 1_000.0));
    assert_eq!(ils.to_ils(10.0, "USD").map(|i| i.ils), Some(35.0));

    let mut reloaded_ils = IlsRates::new(Box::new(StubRateSource(None)), Some(Box::new(DiskRateFile::new(&rate_path))), Box::new(|| 2_000.0));
    assert_eq!(reloaded_ils.to_ils(10.0, "USD").map(|i| (i.ils, i.stale)), Some((35.0, false)));

    let now = || 1_000.0;
    let query = MonthQuery { from: "TLV".into(), to: "FCO".into(), month: "2027-03".into(), return_month: None, currency: "USD".into() };
    let flight_cache = DiskCacheFile::new(&cache_path);
    let mut store = FlightPriceStore::new(Some(&flight_cache), &now);
    assert_eq!(store.month(&StubPrices, &query).unwrap().fares.len(), 1);
    let mut reloaded_store = FlightPriceStore::new(Some(&flight_cache), &now);
    let saved_text = flight_cache.read().unwrap();
    assert!(saved_text.contains("TLV|FCO|2027-03|-|USD"));
    assert_eq!(reloaded_store.month(&StubPrices, &query).unwrap().fares.len(), 1);

    let ecb_cache = DiskCacheFile::new(&ecb_path);
    let xml = r#"<Cube time='2026-11-28'><Cube currency='USD' rate='1.1'/><Cube currency='ILS' rate='3.85'/></Cube>"#.to_string();
    let ok_http = StubHttp(Some(xml));
    let mut ecb = EcbRates::new(&ok_http, Some(&ecb_cache), &now);
    assert!(ecb.usd_to("ILS").unwrap().is_some());
    let down_http = StubHttp(None);
    let mut reloaded_ecb = EcbRates::new(&down_http, Some(&ecb_cache), &now);
    assert!(reloaded_ecb.usd_to("ILS").unwrap().is_some());
}
