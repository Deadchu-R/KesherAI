//! What the app asks of kesherd's engines (the app's side: packages/core/src/kesherd-models-engine.ts): the hand-over
//! of the engine key, and the settings outbox ([`ModelSettings`]).
//!
//! **Not mounted**: no route calls [`answer`]. The app asks [`STATE`] before anything else and, with no answer, keeps its
//! own engines and hands over nothing. Mounting waits for a security review (docs/security/md53-models-owner.md).

use crate::engines::app_key::AppKey;
use crate::engines::model_settings::ModelSettings;
use crate::json::Value;

/// Whether kesherd runs the engines, and where the main one listens.
pub const STATE: &str = "/api/engines/app";
/// The key: `POST {"key"}` hands it over, `DELETE` is the app's goodbye.
pub const KEY: &str = "/api/engines/app/key";
/// The settings the app has still to apply: `GET`, and `POST {"seq"}` once they are saved.
pub const OUTBOX: &str = "/api/engines/app/outbox";

fn object(members: &[(&str, Value)]) -> Value {
    Value::Obj(members.iter().map(|(k, v)| ((*k).to_string(), v.clone())).collect())
}

/// Answers one of the app's requests; `None` for another address. The caller has checked the token and that this kesherd
/// holds `models.owner`. `engine` is the main engine's address, and `stop` ends every engine.
pub(crate) fn answer(method: &str, path: &str, body: Option<&Value>, key: &AppKey, settings: &ModelSettings, engine: &str, stop: &dyn Fn()) -> Option<(u16, Value)> {
    let refused = |why: &str| (400, object(&[("error", Value::text(why))]));
    let done = || (200, object(&[("ok", Value::Bool(true))]));
    Some(match (method, path) {
        ("GET", STATE) => {
            key.renew();
            (200, object(&[("hosted", Value::Bool(true)), ("keyHeld", Value::Bool(key.get().is_some())), ("baseUrl", Value::text(engine))]))
        }
        ("POST", KEY) => match body.and_then(|b| b.get("key")).and_then(Value::as_str) {
            // The key is never in an answer.
            Some(made) if key.set(made) => done(),
            _ => refused("A key of 32 to 200 letters and digits."),
        },
        ("DELETE", KEY) => {
            key.forget();
            stop();
            done()
        }
        ("GET", OUTBOX) => {
            key.renew();
            (200, settings.waiting())
        }
        ("POST", OUTBOX) => match body.and_then(|b| b.get("seq")).and_then(Value::as_f64).filter(|n| *n >= 0.0 && n.fract() == 0.0) {
            Some(seq) => {
                key.renew();
                match settings.applied(seq as u64) {
                    Ok(()) => done(),
                    Err(_) => (500, object(&[("error", Value::text("The list of waiting settings could not be written."))])),
                }
            }
            None => refused("seq: the number of the last change applied."),
        },
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;
    use crate::engines::llama_host::Settings;

    #[test]
    fn the_app_hands_a_key_takes_the_settings_and_says_goodbye() {
        let app = std::env::temp_dir().join(format!("kesher-app-side-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&app);
        std::fs::create_dir_all(&app).unwrap();
        std::fs::write(app.join("config.json"), "{}").unwrap();
        let (key, settings, stops) = (AppKey::default(), ModelSettings::new(&app), Cell::new(0));
        let ask = |method: &str, path: &str, body: &str| {
            let body = Value::parse(body);
            let (status, value) = answer(method, path, body.as_ref(), &key, &settings, "http://127.0.0.1:1/v1", &|| stops.set(stops.get() + 1))?;
            Some((status, value.write()))
        };
        assert!(ask("GET", STATE, "").unwrap().1.contains("\"keyHeld\":false"));
        let made = "k".repeat(40);
        assert_eq!(ask("POST", KEY, r#"{"key":"x"}"#).unwrap().0, 400);
        let (status, said) = ask("POST", KEY, &format!("{{\"key\":\"{made}\"}}")).unwrap();
        assert!(status == 200 && !said.contains(&made) && key.get() == Some(made.clone()));
        assert!(!ask("GET", STATE, "").unwrap().1.contains(&made));
        settings.set(&["engines", "lastModel"], Some(Value::text("m.gguf")));
        settings.save();
        assert!(ask("GET", OUTBOX, "").unwrap().1.contains("m.gguf"));
        assert_eq!(ask("POST", OUTBOX, r#"{"seq":-1}"#).unwrap().0, 400);
        assert_eq!(ask("POST", OUTBOX, r#"{"seq":1}"#).unwrap().0, 200);
        assert!(!ask("GET", OUTBOX, "").unwrap().1.contains("m.gguf"));
        assert_eq!(ask("DELETE", KEY, "").unwrap().0, 200);
        assert!(key.get().is_none() && stops.get() == 1);
        assert_eq!(ask("PUT", KEY, ""), None);
        let _ = std::fs::remove_dir_all(&app);
    }
}
