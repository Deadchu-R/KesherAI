//! The saved places (`GET /api/travel/places`, K96, part; docs/KESHERD.md): `travel-places.json` as the app's store
//! reads it (travel/places.ts). Read only; adding, changing and removing stay in the app.

use crate::api::{Host, Json, Response};
use crate::store_files::parse_json;

use super::settings::object;
use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/travel/places", handle: |_, host| places(host).unwrap_or_else(Response::declined) }];

/// travel/places.ts `PLACES_MAX`.
const MAX: f64 = 500.0;

/// A missing file is no places. A file that cannot be read as the app would is the app's (it sets a damaged one aside).
fn places(host: &dyn Host) -> Option<Response> {
    let file = host.data_dir()?.join("travel-places.json");
    let list = match std::fs::symlink_metadata(&file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        _ => match parse_json(&file)? {
            Json::Arr(items) => items,
            _ => return None,
        },
    };
    let text = |p: &Json, key: &str| p.get(key).and_then(Json::as_str).is_some();
    let kept: Vec<Json> = list.into_iter().filter(|p| text(p, "id") && text(p, "name")).collect();
    Some(Response::ok(&object(vec![("places", Json::Arr(kept)), ("max", Json::number(MAX))])))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;

    #[test]
    fn places_without_a_name_are_left_out_and_a_damaged_file_is_the_apps() {
        let dir = std::env::temp_dir().join(format!("kesherd-places-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let host = FakeHost { data: Some(dir.clone()), ..FakeHost::default() };
        assert_eq!(places(&host).unwrap().body, r#"{"places":[],"max":500}"#);
        std::fs::write(dir.join("travel-places.json"), r#"[{"id":"a","name":"b","lat":1.5},{"id":"c"},3]"#).unwrap();
        assert_eq!(places(&host).unwrap().body, r#"{"places":[{"id":"a","name":"b","lat":1.5}],"max":500}"#);
        std::fs::write(dir.join("travel-places.json"), "{").unwrap();
        assert!(places(&host).is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
