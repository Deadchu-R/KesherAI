# Sync FFI: reactive state subscriptions and delta ingestion

Plan for the sync binding of `kesher-remote-capture`: what the native store exposes, the wire format of a delta, and
how the TypeScript side consumes it. Written while the task that owns this work could not touch `native/**` (see
"Status"), so the Rust source below is ready to drop in.

## Status

- The Rust binding itself (`native/remote-capture/src/node/binding.rs` + one wiring line in
  `native/remote-capture/node/src/lib.rs`) **could not be written by that task**: its file rules allow only
  `apps/**`, `packages/*/src/**`, `plugins/**` and `docs/**`. It needs a task (or a self-work run) that is allowed to
  change `native/remote-capture/**`.
- Everything on the TypeScript side is in place and tested: the contract and the in-memory store in
  `packages/shared/src/sync-ffi.ts`, the loader and the adapter in `packages/core/src/native-sync.ts`.
- iOS/Android reach the same contract through UniFFI (also `native/**`, not in that task); their harnesses use the
  same `SyncAdapter` interface, so nothing on the TS side changes when it lands.

## The contract (`packages/shared/src/sync-ffi.ts`)

One store per process, one `ThreadState` per thread: `messages` in order, the `hlc` stamp of the last applied delta,
and `seq` — a counter that moves on every applied delta so a renderer can skip an update it already rendered.

| Adapter method | Native function (JS name) | Meaning |
| --- | --- | --- |
| `subscribe(threadId, onDelta)` | `subscribe(threadId, cb)` → id | Follow a thread; `""` follows every thread; error-first callback `(error, update)` |
| `unsubscribe(id)` | `unsubscribe(id)` → boolean | Release the subscription (and its threadsafe function); `false` for an unknown id |
| `applyDelta(threadId, hlc, delta)` | `applyDelta(threadId, hlc, buffer)` → update | Ingest a remote delta, notify subscribers, return the update |
| `threadState(threadId)` | `threadState(threadId)` → update \| null | Current snapshot for a late subscriber |
| `subscriptionCount()` | `subscriptionCount()` → number | The leak check: 0 after everything unsubscribed |
| `threadCount()` | `threadCount()` → number | Threads holding state |
| `reset()` | `syncReset()` → number | Teardown: release all subscriptions, clear all threads |
| — | `syncApiVersion()` → 1 | The loader refuses any other version (`SYNC_FFI_VERSION`) |

Semantics both implementations keep:

- A delta is **atomic**: it applies to a copy and is committed only when every line was valid. A malformed delta
  throws and leaves the thread exactly as it was; a thread the failed call created is never inserted.
- An **empty delta is a no-op**: no `seq` bump, no `hlc` change, no notification.
- Subscribing before the thread has state is allowed — the first delta fills it in.
- Nothing throws across the native boundary into a panic: every failure is an error value.

## Delta wire format

UTF-8 text, one operation per line (`\r` line endings tolerated, empty lines skipped):

| Line | Effect |
| --- | --- |
| `a:<text>` | Append a message (the text may contain `:`) |
| `e:<n>:<text>` | Replace the message at index `n` (0-based, must exist) |
| `d:<n>` | Delete the message at index `n` (must exist) |
| `t:<n>` | Truncate to the first `n` messages (`n` larger than the thread is a no-op) |

An index is a plain non-negative integer (`parse::<usize>` / `/^\d+$/`); anything else is `bad index`. A line whose
tag is not one of `a`/`e`/`d`/`t` is `unknown operation`. This is the shape `kesher-sync-core`'s wire format will
carry once that crate exists; today the desktop's harnesses emit it directly.

## How the TypeScript side loads it

```ts
// packages/core/src/native-sync.ts
import { loadSync } from "./native-sync.js";

// The same .node file as the capture addon (apps/desktop/src/native-capture.ts names it):
const sync = loadSync(addonFile(resourcesPath, platform, arch), createRequire(import.meta.url));
const sub = sync.subscribe("thread-1", (update) => render(update));
sync.applyDelta("thread-1", hlc, deltaBytes);
sync.unsubscribe(sub); // subscriptionCount() back at 0 = no leak
```

`loadSync` never throws: no addon, a load error, a missing function or another `syncApiVersion()` all end in
`createMemorySync()` (`mode: "memory"`), which implements the same contract line for line — that is what the tests
run against, and what the desktop keeps using until the addon ships with the binding.

## The Rust source, ready to drop in

Two files, nothing else needed (napi 2 with the `napi6` feature, as pinned in
`native/remote-capture/node/Cargo.toml`):

### 1. `native/remote-capture/src/node/binding.rs` (new file)

```rust
//! Reactive state subscriptions and delta ingestion for the UI layers (napi-rs).
//!
//! The desktop process loads this addon (the same `.node` file as the capture functions in `lib.rs`) so a renderer can
//! follow one thread's updates and push remote deltas into the local replica:
//!
//! ```js
//! const sub = binding.subscribe("thread-1", (err, update) => render(update));
//! const update = binding.applyDelta("thread-1", hlc, Buffer.from(deltaText));
//! binding.unsubscribe(sub);
//! ```
//!
//! JS names are camelCase (`threadId`, `applyDelta`, `subscriptionCount`), like the capture functions. A subscription
//! with an empty thread id follows every thread. The contract the TypeScript side keeps:
//! `packages/shared/src/sync-ffi.ts` (docs/SYNC_FFI.md).
//!
//! State is one [`ThreadState`] per thread: messages in order, the HLC stamp of the last applied delta and `seq`,
//! which the UI uses to skip an update it has already rendered. A delta is UTF-8 text, one operation per line:
//! `a:<text>` appends, `e:<n>:<text>` replaces the message at index `n`, `d:<n>` deletes it, `t:<n>` truncates the
//! thread to its first `n` messages.
//!
//! A delta is atomic: it applies to a copy and is committed only when every line was valid, so a malformed delta
//! leaves the thread exactly as it was (and a thread it created is never inserted). An empty delta changes nothing:
//! no `seq` bump, no `hlc` change, no notification. Applying a delta notifies every subscriber of that thread through
//! its threadsafe function, non-blocking, so a busy renderer never stalls the sync thread. `unsubscribe` releases the
//! threadsafe function and with it the JS callback reference: `subscriptionCount()` back at 0 after the harness
//! unsubscribes is the leak check. Nothing panics across the boundary — a malformed delta comes back as a JS error.

use napi::bindgen_prelude::{Buffer, ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi::{Error, Result};
use napi_derive::napi;
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, OnceLock};

/// The binding's API version (the loader refuses another one).
pub const SYNC_API_VERSION: u32 = 1;

/// One thread's replica: messages in order, the HLC stamp of the last applied delta, and `seq` — a counter that
/// changes on every applied delta so a subscriber can drop an update it has already rendered.
#[derive(Clone)]
pub struct ThreadState {
    /// How many deltas changed this thread.
    pub seq: u32,
    /// The HLC stamp stored with the last applied delta (empty before the first one).
    pub hlc: String,
    /// The messages, oldest first.
    pub messages: Vec<String>,
}

impl ThreadState {
    fn new() -> Self {
        ThreadState { seq: 0, hlc: String::new(), messages: Vec::new() }
    }
}

/// What a subscriber receives after a delta was applied, and what `threadState` returns for a late subscriber.
/// In JS: `{ threadId, seq, hlc, messages }`.
#[napi(object)]
#[derive(Clone)]
pub struct ThreadUpdate {
    /// The thread this update is about.
    pub thread_id: String,
    /// The thread's delta counter after the update.
    pub seq: u32,
    /// The HLC stamp of the last applied delta.
    pub hlc: String,
    /// The thread's messages, oldest first (the snapshot a renderer reconciles against).
    pub messages: Vec<String>,
}

/// One subscription: which thread it follows (empty = every thread) and the JS callback it pushes to.
struct Subscription {
    thread_id: String,
    callback: ThreadsafeFunction<ThreadUpdate>,
}

/// The store: every thread's state and every live subscription.
struct SyncState {
    threads: HashMap<String, ThreadState>,
    subs: HashMap<u32, Subscription>,
    next_sub: u32,
}

/// The one store for the process; created on first use. A poisoned lock is recovered (a panic elsewhere must not
/// brick subscriptions until restart).
fn store() -> MutexGuard<'static, SyncState> {
    static SYNC: OnceLock<Mutex<SyncState>> = OnceLock::new();
    SYNC.get_or_init(|| Mutex::new(SyncState { threads: HashMap::new(), subs: HashMap::new(), next_sub: 1 }))
        .lock()
        .unwrap_or_else(|p| p.into_inner())
}

/// The binding's API version (the loader refuses another one).
#[napi]
pub fn sync_api_version() -> u32 {
    SYNC_API_VERSION
}

/// Starts following a thread — an empty `thread_id` follows every thread — and returns the id for `unsubscribe`.
/// Subscribing before the thread has any state is allowed: the first delta fills it in.
#[napi]
pub fn subscribe(thread_id: String, callback: ThreadsafeFunction<ThreadUpdate>) -> Result<u32> {
    let mut s = store();
    let id = s.next_sub;
    s.next_sub = s.next_sub.wrapping_add(1).max(1);
    s.subs.insert(id, Subscription { thread_id, callback });
    Ok(id)
}

/// Drops one subscription and releases its threadsafe function (which drops the JS callback reference). Returns false
/// for an unknown id, so calling it twice is safe.
#[napi]
pub fn unsubscribe(sub_id: u32) -> Result<bool> {
    let mut s = store();
    match s.subs.remove(&sub_id) {
        Some(sub) => {
            let _ = sub.callback.release();
            Ok(true)
        }
        None => Ok(false),
    }
}

/// Applies one remote delta to a thread, stores its HLC stamp, notifies that thread's subscribers (and the ones
/// following every thread) and returns the update they received. An empty delta is accepted and changes nothing —
/// no `seq` bump and no notification. A malformed delta is a JS error and leaves the thread exactly as it was.
#[napi]
pub fn apply_delta(thread_id: String, hlc: String, delta: Buffer) -> Result<ThreadUpdate> {
    if thread_id.is_empty() {
        return Err(Error::from_reason("a delta needs a thread id"));
    }
    let text = std::str::from_utf8(&delta).map_err(|_| Error::from_reason("the delta is not UTF-8 text"))?;
    let mut s = store();
    let existed = s.threads.contains_key(&thread_id);
    let applied = {
        let thread = s.threads.entry(thread_id.clone()).or_insert_with(ThreadState::new);
        // The delta applies to a copy and is committed only when every line was valid.
        let mut working = thread.clone();
        match apply_ops(text, &mut working) {
            Ok(0) => Ok((update_of(&thread_id, thread), false)),
            Ok(_) => {
                working.seq = working.seq.wrapping_add(1);
                working.hlc = hlc;
                let update = update_of(&thread_id, &working);
                *thread = working;
                Ok((update, true))
            }
            Err(reason) => Err(reason),
        }
    };
    let (update, changed) = match applied {
        Ok(pair) => pair,
        Err(reason) => {
            // A delta that failed on a thread this call created leaves nothing behind.
            if !existed {
                s.threads.remove(&thread_id);
            }
            return Err(Error::from_reason(reason));
        }
    };
    if changed {
        for sub in s.subs.values() {
            if sub.thread_id.is_empty() || sub.thread_id == thread_id {
                let _ = sub.callback.call(Ok(update.clone()), ThreadsafeFunctionCallMode::NonBlocking);
            }
        }
    }
    Ok(update)
}

/// A thread's current state for a late subscriber, or null when the thread has no state yet.
#[napi]
pub fn thread_state(thread_id: String) -> Result<Option<ThreadUpdate>> {
    let s = store();
    Ok(s.threads.get(&thread_id).map(|thread| update_of(&thread_id, thread)))
}

/// How many subscriptions are live — the leak check: back at 0 after the harness unsubscribes.
#[napi]
pub fn subscription_count() -> u32 {
    store().subs.len() as u32
}

/// How many threads hold state.
#[napi]
pub fn thread_count() -> u32 {
    store().threads.len() as u32
}

/// Teardown for the harnesses: releases every subscription and clears every thread; returns how many subscriptions
/// it released.
#[napi]
pub fn sync_reset() -> Result<u32> {
    let mut s = store();
    let released = s.subs.len() as u32;
    for (_, sub) in s.subs.drain() {
        let _ = sub.callback.release();
    }
    s.threads.clear();
    Ok(released)
}

/// The snapshot a subscriber gets for `thread_id`.
fn update_of(thread_id: &str, thread: &ThreadState) -> ThreadUpdate {
    ThreadUpdate {
        thread_id: thread_id.to_string(),
        seq: thread.seq,
        hlc: thread.hlc.clone(),
        messages: thread.messages.clone(),
    }
}

/// One delta line applied to a thread; returns how many operations ran (0 = nothing to do).
fn apply_ops(text: &str, thread: &mut ThreadState) -> std::result::Result<u32, String> {
    let mut ops = 0u32;
    for raw in text.split('\n') {
        let line = raw.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        match line.split_once(':') {
            Some(("a", message)) => {
                thread.messages.push(message.to_string());
                ops += 1;
            }
            Some(("d", index)) => {
                let index = parse_index(index)?;
                if index >= thread.messages.len() {
                    return Err(format!("delete at {index} is past the end"));
                }
                thread.messages.remove(index);
                ops += 1;
            }
            Some(("t", keep)) => {
                thread.messages.truncate(parse_index(keep)?);
                ops += 1;
            }
            Some(("e", rest)) => {
                let (index, message) =
                    rest.split_once(':').ok_or_else(|| "an edit needs an index and a message".to_string())?;
                let index = parse_index(index)?;
                if index >= thread.messages.len() {
                    return Err(format!("edit at {index} is past the end"));
                }
                thread.messages[index] = message.to_string();
                ops += 1;
            }
            _ => {
                let shown: String = line.chars().take(40).collect();
                return Err(format!("unknown operation: {shown}"));
            }
        }
    }
    Ok(ops)
}

/// An operation's index/length argument; never panics on hostile text.
fn parse_index(text: &str) -> std::result::Result<usize, String> {
    text.parse::<usize>().map_err(|_| {
        let shown: String = text.chars().take(12).collect();
        format!("bad index: {shown}")
    })
}
```

### 2. `native/remote-capture/node/src/lib.rs` — one wiring line

Add beside the other `mod`s so the addon registers these functions next to the capture ones:

```rust
/// Reactive state subscriptions and delta ingestion (the file lives under ../src/node of the capture crate and is
/// included here so the addon exports both).
#[path = "../../src/node/binding.rs"]
pub mod binding;
```

### 3. Build and check

```sh
cd native/remote-capture/node
cargo check --offline          # no network: the lock file and the cache hold every dependency
```

Then the harness (desktop, node-only for now): `node tools/test-changed.js` — `sync-ffi.test.ts` and
`native-sync.test.ts` already pin the contract the Rust side has to keep.

## Desktop and mobile harnesses

- **Electron (desktop):** `loadSync(...)` in `packages/core/src/native-sync.ts` — the flow is subscribe →
  `applyDelta` → render → `unsubscribe`, with `subscriptionCount()` as the leak check and `reset()` on teardown.
  Until the addon ships the binding, the same flow runs on the in-memory store, so the UI code does not branch.
- **iOS / Android:** the same `SyncAdapter` interface over a UniFFI binding of the same store (separate crate, also
  under `native/**`). The in-memory store is what those harnesses use until it lands, which is why the contract tests
  in `packages/shared/src/sync-ffi.test.ts` are the single source of truth for both worlds.
