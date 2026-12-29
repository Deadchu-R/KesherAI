//! The load-time changes of the settings, against what packages/core/src/config.ts (`loadConfig`), config-keep.ts and
//! cpu-safety.ts give for the same made-up files. The expected texts are what `JSON.stringify` writes there (key order counts).

use kesher_core::json::Value;
use kesher_core::settings_load::*;

fn parse(text: &str) -> Value {
    Value::parse(text).expect("made-up JSON")
}

#[test]
fn kept_defaults_for_an_installed_file() {
    let mut v = parse(r#"{"taskInbox":{"baseCheck":"mine","autonomy":{"autoMerge":false}},"privacy":null,"extra":[1,"שלום"]}"#);
    assert!(keep_installed_values(&mut v, true, &kept_defaults()));
    assert_eq!(
        v.write(),
        r#"{"taskInbox":{"baseCheck":"mine","autonomy":{"autoMerge":false},"opencode":{"freeTrainingOk":true},"geminiCode":{"freeTrainingOk":true},"detectPaths":false},"privacy":null,"extra":[1,"שלום"],"quickAsk":{"daytime":true},"defaultsKept":3}"#
    );
    assert!(!keep_installed_values(&mut v, true, &kept_defaults()));
}

#[test]
fn kept_defaults_for_a_new_install_only_marks() {
    let mut v = parse("{}");
    assert!(keep_installed_values(&mut v, false, &kept_defaults()));
    assert_eq!(v.write(), r#"{"defaultsKept":3}"#);
}

#[test]
fn kept_defaults_resume_from_the_recorded_number() {
    let mut v = parse(r#"{"defaultsKept":2}"#);
    assert!(keep_installed_values(&mut v, true, &kept_defaults()));
    assert_eq!(v.write(), r#"{"defaultsKept":3,"taskInbox":{"detectPaths":false}}"#);
    let mut done = parse(r#"{"defaultsKept":5}"#);
    assert!(!keep_installed_values(&mut done, true, &kept_defaults()));
    let mut text = parse(r#"{"defaultsKept":"2"}"#);
    assert!(keep_installed_values(&mut text, false, &kept_defaults()));
    assert_eq!(text.write(), r#"{"defaultsKept":3}"#);
}

#[test]
fn cloud_kinds_reset_once() {
    let mut v = parse(r#"{"autoRoute":{"cloudKinds":["research"],"x":1}}"#);
    assert!(reset_cloud_kinds(&mut v));
    assert_eq!(v.write(), r#"{"autoRoute":{"cloudKinds":[],"x":1,"cloudKindsReset":true}}"#);
    assert!(!reset_cloud_kinds(&mut v));
    let mut chosen = parse(r#"{"autoRoute":{"cloudKinds":["research","code"],"cloudKindsReset":false}}"#);
    assert!(reset_cloud_kinds(&mut chosen));
    assert_eq!(chosen.write(), r#"{"autoRoute":{"cloudKinds":["research","code"],"cloudKindsReset":true}}"#);
}

#[test]
fn providers_on_the_internet_become_cloud() {
    let text = r#"{"providers":[{"id":"a","baseUrl":"https://api.example.com/v1","location":"server"},{"id":"b","baseUrl":"HTTP://example.org"},{"id":"c","baseUrl":"http://192.168.1.5:8080","location":"server"},{"id":"d","baseUrl":"https://box.tail1234.ts.net","location":"server"},{"id":"e","baseUrl":"https://api.example.com","location":"local"},{"id":"f","location":"server"},{"id":"g","baseUrl":"ftp://x.example.com"}]}"#;
    let mut v = parse(text);
    assert!(relabel_cloud_providers(&mut v, ""));
    assert_eq!(
        v.write(),
        r#"{"providers":[{"id":"a","baseUrl":"https://api.example.com/v1","location":"cloud"},{"id":"b","baseUrl":"HTTP://example.org","location":"cloud"},{"id":"c","baseUrl":"http://192.168.1.5:8080","location":"server"},{"id":"d","baseUrl":"https://box.tail1234.ts.net","location":"server"},{"id":"e","baseUrl":"https://api.example.com","location":"local"},{"id":"f","location":"server"},{"id":"g","baseUrl":"ftp://x.example.com"}]}"#
    );
    // With a tailnet named, a `*.ts.net` address that is not in it is the internet.
    let mut named = parse(r#"{"providers":[{"baseUrl":"https://box.other.ts.net","location":"server"}]}"#);
    assert!(relabel_cloud_providers(&mut named, "mine.ts.net"));
    assert_eq!(named.write(), r#"{"providers":[{"baseUrl":"https://box.other.ts.net","location":"cloud"}]}"#);
    assert!(is_ts_net_url("https://Box.Tail.ts.net./x"));
    assert!(!is_ts_net_url("https://ts.net"));
    assert!(!is_ts_net_url("nonsense"));
}

#[test]
fn cpu_safety_once() {
    let mut v = parse(r#"{"guard":{"maxCpuPercent":0,"maxCpuTemp":0,"keep":"כן"},"cpuPool":{"pinCcd":false,"n":2}}"#);
    assert!(migrate_cpu_safety(&mut v));
    assert_eq!(v.write(), r#"{"guard":{"maxCpuPercent":85,"maxCpuTemp":90,"keep":"כן","resumeCpuTemp":80},"cpuPool":{"n":2}}"#);
    assert!(!migrate_cpu_safety(&mut v));
    let mut chosen = parse(r#"{"guard":{"maxCpuPercent":50,"maxCpuTemp":84},"cpuPool":{"pinCcd":true}}"#);
    assert!(migrate_cpu_safety(&mut chosen));
    assert_eq!(chosen.write(), r#"{"guard":{"maxCpuPercent":50,"maxCpuTemp":84,"resumeCpuTemp":77},"cpuPool":{"pinCcd":true}}"#);
}

#[test]
fn everything_in_load_order() {
    let mut v = parse(
        r#"{"autoRoute":{"cloudKinds":["research"]},"providers":[{"baseUrl":"https://api.example.com","location":"server"}],"guard":{},"cpuPool":{},"lightProfile":{"v":3}}"#,
    );
    let got = migrate_loaded(&mut v, "");
    assert_eq!(got, Migrated { kept: false, cloud_kinds: true, relabeled: true, cpu_safety: true, game_mode: false });
    assert_eq!(
        v.write(),
        r#"{"autoRoute":{"cloudKinds":[],"cloudKindsReset":true},"providers":[{"baseUrl":"https://api.example.com","location":"cloud"}],"guard":{"maxCpuPercent":85,"maxCpuTemp":90,"resumeCpuTemp":80},"cpuPool":{},"lightProfile":{"v":3}}"#
    );
    let mut empty = parse("[]");
    assert_eq!(migrate_loaded(&mut empty, ""), Migrated::default());
}
