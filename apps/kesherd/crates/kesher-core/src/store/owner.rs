//! `ChatOwner` (docs/KESHERD.md, "Moving the live-chat owner", step 2): the one writer of the chat files while the app's
//! `Library` is its client (packages/core/src/kesherd-chats.ts). The app sends the text its own `JSON.stringify` made;
//! only the value of `updatedAt` is replaced, so every other byte is the app's, half surrogate pairs included. Each chat
//! has one lane: its commands run one at a time, one that arrives after a later one of the same app is refused, and one
//! sent again after it was done gets the same answer (the app did not receive it).

use std::borrow::Cow;
use std::collections::HashMap;
use std::ops::Range;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::store::api::ChatFiles;
use crate::store::chats::encode_checked;
use crate::store::summaries::string_end;

/// The time a save is stamped with.
pub trait Clock {
    /// As `new Date().toISOString()` writes it.
    fn now_iso(&self) -> String;
}

/// This computer's clock.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_iso(&self) -> String {
        let ms = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
        crate::games::unreal_bridge::iso(ms as f64)
    }
}

/// Where a command's place in its app's order is: the app's run and a number that only grows in it.
#[derive(Debug, Clone, Copy)]
pub struct Order<'a> {
    /// Names one run of the app.
    pub writer: &'a str,
    /// The command's number in that run.
    pub seq: u64,
}

/// What a save did.
#[derive(Debug, PartialEq)]
pub enum Saved {
    /// Written; `updated_at` is the new stamp (none when the text was written as it is), `copy_error` why the sync
    /// folder's copy is missing.
    Done { updated_at: Option<String>, copy_error: Option<String> },
    /// A later command of this chat was already done: nothing was written.
    Late,
}

/// The last command done in a lane: its app, its number and the stamp it gave.
type Lane = Arc<Mutex<Option<(String, u64, Option<String>)>>>;

/// The owner of the chats' writes.
pub struct ChatOwner<C: Clock> {
    clock: C,
    lanes: Mutex<HashMap<String, Lane>>,
}

impl<C: Clock> ChatOwner<C> {
    /// An owner with no command done yet.
    pub fn new(clock: C) -> Self {
        ChatOwner { clock, lanes: Mutex::default() }
    }

    /// Runs one command of a chat in its lane, and returns the stamp it gave; `None` for a command older than the last
    /// one done. Its number counts only once it succeeded, so a failed one can be sent again.
    fn in_lane(&self, id: &str, order: Order<'_>, job: impl FnOnce() -> Result<Option<String>, String>) -> Result<Option<Option<String>>, String> {
        let lane = Arc::clone(self.lanes.lock().map_err(|_| "the chat owner failed")?.entry(id.to_string()).or_default());
        let mut done = lane.lock().map_err(|_| "the chat owner failed")?;
        if let Some((writer, seq, stamp)) = done.as_ref() {
            if writer == order.writer && *seq >= order.seq {
                return Ok((*seq == order.seq).then(|| stamp.clone()));
            }
        }
        let stamp = job()?;
        *done = Some((order.writer.to_string(), order.seq, stamp.clone()));
        Ok(Some(stamp))
    }

    /// Runs any other command of one thing in its own lane, by the same rules; `false` when a later one was already done.
    pub fn in_order(&self, id: &str, order: Order<'_>, job: impl FnOnce() -> Result<(), String>) -> Result<bool, String> {
        Ok(self.in_lane(id, order, || job().map(|()| None))?.is_some())
    }

    /// Writes a chat. With `stamp`, `updatedAt` becomes now; without it (a chat from another computer) the text stays.
    /// `copy` is the sync folder's store: its failure is told, not an error, as in the app.
    pub fn save(&self, files: &dyn ChatFiles, copy: Option<&dyn ChatFiles>, id: &str, order: Order<'_>, text: &str, stamp: bool) -> Result<Saved, String> {
        self.change(files, copy, id, order, stamp, || Ok(Cow::Borrowed(text)))
    }

    /// [`save`](Self::save) of a text made inside the chat's lane, so it can be built from the file as it is then.
    pub fn change<'t>(
        &self,
        files: &dyn ChatFiles,
        copy: Option<&dyn ChatFiles>,
        id: &str,
        order: Order<'_>,
        stamp: bool,
        text: impl FnOnce() -> Result<Cow<'t, str>, String>,
    ) -> Result<Saved, String> {
        let mut copy_error = None;
        let done = self.in_lane(id, order, || {
            let text = text()?;
            let at = updated_at_of(&text, id).ok_or("not this chat's text")?;
            let updated_at = stamp.then(|| self.clock.now_iso());
            let stamped = updated_at.as_ref().map(|now| format!("{}\"{now}\"{}", &text[..at.start], &text[at.end..]));
            let bytes = encode_checked(stamped.as_deref().unwrap_or(&text))?;
            files.write(id, &bytes)?;
            copy_error = copy.and_then(|copy| copy.write(id, &bytes).err());
            Ok(updated_at)
        })?;
        Ok(done.map_or(Saved::Late, |updated_at| Saved::Done { updated_at, copy_error }))
    }

    /// Deletes a chat and its copy (a copy that stays is told); `false` when a later command was already done.
    pub fn delete(&self, files: &dyn ChatFiles, copy: Option<&dyn ChatFiles>, id: &str, order: Order<'_>) -> Result<bool, String> {
        let done = self.in_lane(id, order, || {
            files.remove(id)?;
            if let Some(copy) = copy {
                let _ = copy.remove(id);
            }
            Ok(None)
        })?;
        Ok(done.is_some())
    }
}

/// The top-level `updatedAt` of chat `id`'s text, as [`ChatOwner`] would find it.
pub(crate) fn updated_at_in<'a>(text: &'a str, id: &str) -> Option<&'a str> {
    let at = updated_at_of(text, id)?;
    text.get(at.start + 1..at.end - 1)
}

/// Where the value of the top-level `updatedAt` is (quotes included), when `text` is one whole JSON object, as
/// `JSON.stringify` writes it, whose `id` is `id`. A scan, not a parse: no limit on depth, no character changed.
fn updated_at_of(text: &str, id: &str) -> Option<Range<usize>> {
    let b = text.as_bytes();
    if b.first() != Some(&b'{') || b.last() != Some(&b'}') {
        return None;
    }
    let (mut at, mut depth) = (0, 0usize);
    let (mut key, mut updated_at, mut same_id) = ("", None, false);
    while at < b.len() {
        match b[at] {
            b'{' | b'[' => depth += 1,
            b'}' | b']' => {
                depth = depth.checked_sub(1)?;
                // The object ends where the text does, or this is not one object.
                if depth == 0 && at + 1 != b.len() {
                    return None;
                }
            }
            b'"' => {
                let end = string_end(b, at)?;
                if depth == 1 {
                    let inside = text.get(at + 1..end - 1)?;
                    if b.get(end) == Some(&b':') {
                        key = inside;
                    } else if key == "id" {
                        same_id = inside == id;
                    } else if key == "updatedAt" {
                        updated_at = Some(at..end);
                    }
                }
                at = end;
                continue;
            }
            b',' if depth == 1 => key = "",
            _ => {}
        }
        at += 1;
    }
    updated_at.filter(|_| depth == 0 && same_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::api::FakeChatFiles;
    use std::sync::atomic::Ordering;

    struct Fixed;
    impl Clock for Fixed {
        fn now_iso(&self) -> String {
            "NOW".to_string()
        }
    }

    const CHAT: &str = r#"{"id":"c","updatedAt":"old","messages":[{"id":"m","updatedAt":"in","text":"\ud800 }\""}]}"#;

    fn text(files: &FakeChatFiles) -> String {
        String::from_utf8(files.0.lock().unwrap()["c"].clone()).unwrap()
    }

    #[test]
    fn only_the_top_stamp_changes() {
        let (owner, files, copy) = (ChatOwner::new(Fixed), FakeChatFiles::default(), FakeChatFiles::default());
        let done = owner.save(&files, Some(&copy), "c", Order { writer: "a", seq: 1 }, CHAT, true).unwrap();
        assert_eq!(done, Saved::Done { updated_at: Some("NOW".into()), copy_error: None });
        assert_eq!(text(&files), CHAT.replace("\"old\"", "\"NOW\""));
        assert_eq!(text(&copy), text(&files));
        owner.save(&files, None, "c", Order { writer: "a", seq: 2 }, CHAT, false).unwrap();
        assert_eq!(text(&files), CHAT);
    }

    #[test]
    fn a_text_that_is_not_the_whole_chat_is_refused() {
        let (owner, files) = (ChatOwner::new(Fixed), FakeChatFiles::default());
        let order = Order { writer: "a", seq: 1 };
        for bad in [&CHAT[..CHAT.len() - 1], &CHAT[..40], r#"{"id":"d","updatedAt":"x"}"#, r#"{"id":"c"}"#, r#"{"id":"c","updatedAt":"x"}{}"#, "[]", ""] {
            assert!(owner.save(&files, None, "c", order, bad, true).is_err(), "{bad}");
        }
        assert!(files.0.lock().unwrap().is_empty());
    }

    #[test]
    fn a_late_command_is_refused_and_a_failed_one_can_be_sent_again() {
        let (owner, files) = (ChatOwner::new(Fixed), FakeChatFiles::default());
        let order = |writer, seq| Order { writer, seq };
        files.1.store(true, Ordering::SeqCst);
        assert!(owner.save(&files, None, "c", order("a", 5), CHAT, true).is_err());
        files.1.store(false, Ordering::SeqCst);
        let first = owner.save(&files, None, "c", order("a", 5), CHAT, true);
        assert!(matches!(first, Ok(Saved::Done { .. })));
        // Sent again: the same answer, nothing written.
        files.1.store(true, Ordering::SeqCst);
        assert_eq!(owner.save(&files, None, "c", order("a", 5), CHAT, true), first);
        files.1.store(false, Ordering::SeqCst);
        assert!(owner.delete(&files, None, "c", order("a", 7)).unwrap());
        assert_eq!(owner.save(&files, None, "c", order("a", 6), CHAT, true), Ok(Saved::Late));
        assert!(files.0.lock().unwrap().is_empty());
        // The next run of the app counts from the start again.
        assert!(matches!(owner.save(&files, None, "c", order("b", 1), CHAT, true), Ok(Saved::Done { .. })));
    }
}
