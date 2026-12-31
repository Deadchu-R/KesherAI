//! JSON text for a big value without holding the server's thread for the whole of it.
//!
//! A long run's chat is several MB; one `JSON.stringify` of it blocked every request for the length of the call on each
//! save (WORK_LIST 06.12, server loop blockers suspect 2). [`stringify_in_slices`] builds the same text piece by piece
//! (the big arrays element by element, a few levels deep) and gives the event loop a turn whenever a slice has run for
//! [`SLICE_MS`], so requests and timers go on between the pieces. The result is byte-for-byte what `JSON.stringify`
//! returns; small values take the one-call path.
//!
//! Port of `packages/core/src/json-slices.ts` (R151). The TypeScript walks a live JS value (with `toJSON`, `undefined`
//! and functions); this port walks a [`Value`] — the JSON value the Rust side already has — so the walk is the same
//! shape but over `Arr`/`Obj` only. The clock and the yield are injected, as in the TypeScript, so a test can count
//! the yields without a real event loop.

use kesher_base::json::Value;

/// How long one slice may run before the event loop gets a turn.
pub const SLICE_MS: u64 = 8;

/// Arrays shorter than this are written with one `Value::write` call (cheap, no point in slicing).
const SLICE_ARRAYS_FROM: usize = 32;

/// How deep the walk goes (chat → messages → a message → its events); below this, one call per value.
const MAX_DEPTH: usize = 4;

/// The JSON text of `value`, the same as `JSON.stringify(value)`, built in slices that let the event loop run between
/// them. Values below the walked depth go through [`Value::write`] as they are, so its rules hold everywhere.
///
/// `now` reads the clock in milliseconds and `yield_now` gives the event loop a turn; both are injected so a test can
/// count the yields. The walk yields after every element of a walked array and after every member of a walked object,
/// and only when the slice has run for [`SLICE_MS`] since the last yield.
pub fn stringify_in_slices(value: &Value, now: &dyn Fn() -> u64, yield_now: &dyn Fn()) -> String {
    let mut last = now();
    let mut breathe = || {
        if now().saturating_sub(last) >= SLICE_MS {
            last = now();
            yield_now();
        }
    };
    write(value, 0, &mut breathe)
}

fn write(value: &Value, depth: usize, breathe: &mut dyn FnMut()) -> String {
    // Small values take the one-call path: the walk only goes a few levels deep.
    if depth >= MAX_DEPTH {
        return value.write();
    }
    match value {
        Value::Arr(items) => {
            if items.len() < SLICE_ARRAYS_FROM && depth > 0 {
                return value.write();
            }
            let mut parts: Vec<String> = Vec::with_capacity(items.len());
            for item in items {
                parts.push(write(item, depth + 1, breathe));
                breathe();
            }
            format!("[{}]", parts.join(","))
        }
        Value::Obj(members) => {
            let mut parts: Vec<String> = Vec::with_capacity(members.len());
            for (key, member) in members {
                parts.push(format!("{}:{}", Value::text(key.clone()).write(), write(member, depth + 1, breathe)));
                breathe();
            }
            format!("{{{}}}", parts.join(","))
        }
        _ => value.write(),
    }
}

#[cfg(test)]
mod t {
    use super::*;

    fn big_chat() -> Value {
        let mut messages = Vec::new();
        for i in 0..80 {
            messages.push(Value::Obj(vec![
                ("id".into(), Value::text(format!("m{i}"))),
                ("role".into(), Value::text(if i % 2 == 1 { "assistant" } else { "user" })),
                ("content".into(), Value::text("x".repeat(200))),
            ]));
        }
        Value::Obj(vec![
            ("id".into(), Value::text("c1")),
            ("title".into(), Value::text("שיחה \"ארוכה\"")),
            ("messages".into(), Value::Arr(messages)),
        ])
    }

    #[test]
    fn stringify_in_slices_matches_value_write() {
        let value = big_chat();
        let yields = std::cell::Cell::new(0u32);
        let clock = std::cell::Cell::new(0u64);
        let text = stringify_in_slices(&value, &|| {
            clock.set(clock.get() + 1);
            clock.get()
        }, &|| yields.set(yields.get() + 1));
        assert_eq!(text, value.write());
        assert!(yields.get() > 10, "expected many yields, got {}", yields.get());
    }

    #[test]
    fn stringify_in_slices_does_not_yield_for_a_small_value() {
        let value = Value::Obj(vec![("a".into(), Value::number(1.0)), ("b".into(), Value::Arr(vec![Value::number(1.0), Value::number(2.0)]))]);
        let yields = std::cell::Cell::new(0u32);
        stringify_in_slices(&value, &|| 0, &|| yields.set(yields.get() + 1));
        assert_eq!(yields.get(), 0);
    }
}
