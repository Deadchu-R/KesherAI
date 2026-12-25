//! Interfaces of the stores: the history (packages/core/src/history-db.ts) and the chats
//! (packages/core/src/conversations.ts and library.ts), each with a fake for tests. Change the types together with the
//! TypeScript. The real stores are later items.

use std::collections::BTreeMap;

use crate::json::Value;
use crate::{record, string_union};

string_union! {
    /// What a history item is.
    HistoryKind { Chat => "chat", Task => "task", Research => "research", }
}

record! {
    /// One item of history, as stored.
    HistoryItem {
        kind: HistoryKind => "kind",
        id: String => "id",
        title: String => "title",
        updated_at: String => "updatedAt",
        text: String => "text",
        meta: Option<Value> => "meta",
    }
}

record! {
    /// One line of a history list: the item without its text.
    HistorySummary {
        kind: HistoryKind => "kind",
        id: String => "id",
        title: String => "title",
        updated_at: String => "updatedAt",
        snippet: String => "snippet",
        meta: Option<Value> => "meta",
    }
}

/// What a list asks for.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct HistoryQuery {
    /// Only this kind.
    pub kind: Option<HistoryKind>,
    /// Words to look for in the title and text.
    pub q: Option<String>,
    /// Only items updated before this time.
    pub before: Option<String>,
    /// At most this many (1 to 200, default 50).
    pub limit: Option<usize>,
}

record! {
    /// One entry of the change feed.
    HistoryChange {
        seq: f64 => "seq",
        kind: HistoryKind => "kind",
        id: String => "id",
        deleted: Option<bool> => "deleted",
        item: Option<HistoryItem> => "item",
    }
}

/// What a change-feed read asks for.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct HistoryChangesQuery {
    /// Only changes after this number.
    pub since: u64,
    /// At most this many changes (1 to 500, default 200).
    pub limit: Option<usize>,
    /// About this many bytes of text and titles at most.
    pub max_bytes: Option<usize>,
}

record! {
    /// One page of the change feed.
    HistoryChangesPage {
        changes: Vec<HistoryChange> => "changes",
        next: f64 => "next",
        more: bool => "more",
        last: f64 => "last",
    }
}

/// The history, whichever file holds it.
pub trait HistoryStore {
    /// Adds or replaces an item.
    fn put(&mut self, item: HistoryItem) -> Result<(), String>;
    /// Removes an item (nothing when absent).
    fn remove(&mut self, kind: HistoryKind, id: &str) -> Result<(), String>;
    /// One item with its text.
    fn get(&self, kind: HistoryKind, id: &str) -> Result<Option<HistoryItem>, String>;
    /// Items newest first, without their text.
    fn list(&self, query: &HistoryQuery) -> Result<Vec<HistorySummary>, String>;
    /// The `updatedAt` of every stored item of a kind, by id.
    fn stamps(&self, kind: HistoryKind) -> Result<BTreeMap<String, String>, String>;
    /// The changes after a number, oldest first, in a bounded page.
    fn changes(&self, query: &HistoryChangesQuery) -> Result<HistoryChangesPage, String>;
}

/// A chat as its file holds it. The whole object is carried, so no member is lost.
#[derive(Debug, Clone, PartialEq)]
pub struct ChatRecord(pub Value);

impl ChatRecord {
    fn text(&self, key: &str) -> &str {
        self.0.get(key).and_then(Value::as_str).unwrap_or_default()
    }
    /// Its id.
    pub fn id(&self) -> &str {
        self.text("id")
    }
    /// Its title.
    pub fn title(&self) -> &str {
        self.text("title")
    }
    /// When it last changed (ISO 8601).
    pub fn updated_at(&self) -> &str {
        self.text("updatedAt")
    }
    /// Whether it is kept out of search and memory.
    pub fn incognito(&self) -> bool {
        self.0.get("incognito") == Some(&Value::Bool(true))
    }
}

/// The saved chats.
pub trait ChatStore {
    /// Every chat without its `messages` and `events`, newest first. `project` filters: `Some(None)` keeps the chats
    /// whose `projectId` is `null`, `Some(Some(id))` that project's.
    fn summaries(&self, project: Option<Option<&str>>) -> Result<Vec<Value>, String>;
    /// Every chat, newest first.
    fn list(&self) -> Result<Vec<ChatRecord>, String>;
    /// One chat.
    fn get(&self, id: &str) -> Result<Option<ChatRecord>, String>;
    /// Writes a chat.
    fn save(&mut self, chat: ChatRecord) -> Result<(), String>;
    /// Deletes a chat; whether it was there.
    fn delete(&mut self, id: &str) -> Result<bool, String>;
}

/// The writes [`crate::store::owner::ChatOwner`] makes: one chat's file, already encoded.
pub trait ChatFiles {
    /// Puts the file in place whole: a failure leaves the old one.
    fn write(&self, id: &str, bytes: &[u8]) -> Result<(), String>;
    /// Removes it; whether it was there.
    fn remove(&self, id: &str) -> Result<bool, String>;
}

/// Chat files in memory; `.1` makes every write fail.
#[derive(Debug, Default)]
pub struct FakeChatFiles(pub std::sync::Mutex<BTreeMap<String, Vec<u8>>>, pub std::sync::atomic::AtomicBool);

impl ChatFiles for FakeChatFiles {
    fn write(&self, id: &str, bytes: &[u8]) -> Result<(), String> {
        if self.1.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("the disk is full".to_string());
        }
        self.0.lock().map_err(|_| "poisoned")?.insert(id.to_string(), bytes.to_vec());
        Ok(())
    }
    fn remove(&self, id: &str) -> Result<bool, String> {
        Ok(self.0.lock().map_err(|_| "poisoned")?.remove(id).is_some())
    }
}

/// A history in memory. Its snippet is the start of the text: the passage around searched words is the real store's.
#[derive(Debug, Default)]
pub struct FakeHistoryStore {
    items: BTreeMap<(&'static str, String), HistoryItem>,
    feed: Vec<HistoryChange>,
    last: u64,
}

impl FakeHistoryStore {
    fn changed(&mut self, kind: HistoryKind, id: &str, item: Option<HistoryItem>) {
        self.last += 1;
        self.feed.retain(|c| c.kind != kind || c.id != id);
        let deleted = item.is_none().then_some(true);
        self.feed.push(HistoryChange { seq: self.last as f64, kind, id: id.to_string(), deleted, item });
    }
}

impl HistoryStore for FakeHistoryStore {
    fn put(&mut self, item: HistoryItem) -> Result<(), String> {
        self.changed(item.kind, &item.id, Some(item.clone()));
        self.items.insert((item.kind.as_str(), item.id.clone()), item);
        Ok(())
    }
    fn remove(&mut self, kind: HistoryKind, id: &str) -> Result<(), String> {
        if self.items.remove(&(kind.as_str(), id.to_string())).is_some() {
            self.changed(kind, id, None);
        }
        Ok(())
    }
    fn get(&self, kind: HistoryKind, id: &str) -> Result<Option<HistoryItem>, String> {
        Ok(self.items.get(&(kind.as_str(), id.to_string())).cloned())
    }
    fn list(&self, query: &HistoryQuery) -> Result<Vec<HistorySummary>, String> {
        let q = query.q.as_deref().unwrap_or_default().to_lowercase();
        let mut found: Vec<&HistoryItem> = self
            .items
            .values()
            .filter(|i| query.kind.is_none_or(|k| k == i.kind))
            .filter(|i| query.before.as_ref().is_none_or(|b| &i.updated_at < b))
            .filter(|i| i.title.to_lowercase().contains(&q) || i.text.to_lowercase().contains(&q))
            .collect();
        found.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        let summary = |i: &HistoryItem| HistorySummary {
            kind: i.kind,
            id: i.id.clone(),
            title: i.title.clone(),
            updated_at: i.updated_at.clone(),
            snippet: i.text.chars().take(160).collect(),
            meta: i.meta.clone(),
        };
        Ok(found.into_iter().take(query.limit.unwrap_or(50).clamp(1, 200)).map(summary).collect())
    }
    fn stamps(&self, kind: HistoryKind) -> Result<BTreeMap<String, String>, String> {
        Ok(self.items.values().filter(|i| i.kind == kind).map(|i| (i.id.clone(), i.updated_at.clone())).collect())
    }
    fn changes(&self, query: &HistoryChangesQuery) -> Result<HistoryChangesPage, String> {
        let after: Vec<&HistoryChange> = self.feed.iter().filter(|c| c.seq > query.since as f64).collect();
        let changes: Vec<HistoryChange> = after.iter().take(query.limit.unwrap_or(200).clamp(1, 500)).map(|c| (*c).clone()).collect();
        let next = changes.last().map_or(query.since as f64, |c| c.seq);
        Ok(HistoryChangesPage { more: changes.len() < after.len(), changes, next, last: self.last as f64 })
    }
}

/// Chats in memory.
#[derive(Debug, Default)]
pub struct FakeChatStore(pub BTreeMap<String, ChatRecord>);

impl ChatStore for FakeChatStore {
    fn summaries(&self, project: Option<Option<&str>>) -> Result<Vec<Value>, String> {
        let wanted = |chat: &Value| match project {
            None => true,
            Some(None) => chat.get("projectId") == Some(&Value::Null),
            Some(Some(id)) => chat.get("projectId").and_then(Value::as_str) == Some(id),
        };
        let strip = |chat: Value| match chat {
            Value::Obj(mut members) => {
                members.retain(|(key, _)| key != "messages" && key != "events");
                Value::Obj(members)
            }
            other => other,
        };
        Ok(self.list()?.into_iter().map(|c| strip(c.0)).filter(wanted).collect())
    }
    fn list(&self) -> Result<Vec<ChatRecord>, String> {
        let mut chats: Vec<ChatRecord> = self.0.values().cloned().collect();
        chats.sort_by(|a, b| b.updated_at().cmp(a.updated_at()));
        Ok(chats)
    }
    fn get(&self, id: &str) -> Result<Option<ChatRecord>, String> {
        Ok(self.0.get(id).cloned())
    }
    fn save(&mut self, chat: ChatRecord) -> Result<(), String> {
        if chat.id().is_empty() {
            return Err("a chat needs an id".to_string());
        }
        self.0.insert(chat.id().to_string(), chat);
        Ok(())
    }
    fn delete(&mut self, id: &str) -> Result<bool, String> {
        Ok(self.0.remove(id).is_some())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::test_lines::round_trip;

    const FIXTURES: &str = include_str!("../../tests/fixtures/store.jsonl");

    #[test]
    fn typescript_values_round_trip() {
        round_trip::<HistoryItem>(FIXTURES, "HistoryItem");
        round_trip::<HistorySummary>(FIXTURES, "HistorySummary");
        round_trip::<HistoryChangesPage>(FIXTURES, "HistoryChangesPage");
    }

    #[test]
    fn the_fake_history_lists_and_feeds() {
        let mut store = FakeHistoryStore::default();
        let item = |id: &str, at: &str| HistoryItem { kind: HistoryKind::Chat, id: id.into(), title: id.into(), updated_at: at.into(), text: "Some words".into(), meta: None };
        store.put(item("a", "2026-01-01")).unwrap();
        store.put(item("b", "2026-01-02")).unwrap();
        let ids: Vec<String> = store.list(&HistoryQuery { q: Some("WORDS".into()), ..Default::default() }).unwrap().into_iter().map(|s| s.id).collect();
        assert_eq!(ids, ["b", "a"]);
        store.remove(HistoryKind::Chat, "a").unwrap();
        let first = store.changes(&HistoryChangesQuery { limit: Some(1), ..Default::default() }).unwrap();
        assert_eq!((first.changes[0].id.as_str(), first.next, first.more, first.last), ("b", 2.0, true, 3.0));
        let rest = store.changes(&HistoryChangesQuery { since: 2, ..Default::default() }).unwrap();
        assert_eq!((rest.changes[0].deleted, rest.more), (Some(true), false));
        assert_eq!(store.get(HistoryKind::Chat, "a").unwrap(), None);
    }

    #[test]
    fn the_fake_chats_keep_every_member() {
        let mut store = FakeChatStore::default();
        let chat = ChatRecord(Value::parse(r#"{"id":"c","title":"T","updatedAt":"2026","incognito":true,"events":[]}"#).unwrap());
        store.save(chat.clone()).unwrap();
        assert_eq!(store.get("c").unwrap(), Some(chat.clone()));
        assert!(chat.incognito());
        assert_eq!(store.summaries(None).unwrap()[0].write(), r#"{"id":"c","title":"T","updatedAt":"2026","incognito":true}"#);
        assert!(store.summaries(Some(Some("p"))).unwrap().is_empty());
        assert_eq!((store.list().unwrap().len(), store.delete("c").unwrap(), store.delete("c").unwrap()), (1, true, false));
    }
}
