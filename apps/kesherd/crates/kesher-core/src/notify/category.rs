//! "What reaches the phone": `shared/notify-categories.ts`, the quiet hours of `shared/schedule-uses.ts`, and the
//! `phoneWorthy` / `phoneAllowed` of `core/notify.ts`. A note is a JSON value shaped like `Note`.

use crate::engines::js::truthy;
use crate::json::Value;
use crate::local_time::Zone;
use crate::tasks::schedule::in_window;

/// One category: id, name and hint in Hebrew and English, whether it reaches the phone by default, Android channel.
pub struct Category {
    pub id: &'static str,
    pub he: &'static str,
    pub en: &'static str,
    pub hint_he: &'static str,
    pub hint_en: &'static str,
    pub phone: bool,
    pub channel: &'static str,
}

const fn category(id: &'static str, he: &'static str, en: &'static str, hint_he: &'static str, hint_en: &'static str, phone: bool, channel: &'static str) -> Category {
    Category { id, he, en, hint_he, hint_en, phone, channel }
}

/// `NOTIFY_CATEGORIES`, in the settings card's order.
pub const NOTIFY_CATEGORIES: [Category; 9] = [
    category("approvals", "אישורים", "Approvals", "סוכן מחכה לאישור או לתשובה שלך", "An agent waits for your approval or answer", true, "waiting"),
    category("tasks", "משימות להרצה", "Tasks to run", "\"להריץ את המשימה?\" ומה שמחכה שתפעיל", "\"Run this task?\" and work waiting for you to start", true, "waiting"),
    category("bigTasks", "תחילת וסוף משימות גדולות", "Big tasks start and end", "משימה ארוכה התחילה, הסתיימה או נכשלה", "A long task started, finished or failed", true, "done"),
    category("chats", "צ'אטים שהסתיימו", "Finished chats", "עבודה ארוכה בצ'אט הסתיימה", "Long work in a chat is done", true, "done"),
    category("research", "מחקרים", "Research", "מחקר מוכן לקריאה", "A research report is ready", true, "research"),
    category("reminders", "תזכורות", "Reminders", "טיימרים ותזכורות שקבעת", "Timers and reminders you set", true, "waiting"),
    category("handoffs", "העברות בין סוכנים", "Handoffs between agents", "משימה עברה מסוכן לסוכן", "A task moved from one agent to another", false, "done"),
    category("quotas", "מכסות", "Quotas", "ספק נגמר או חזר", "A provider ran out or came back", false, "done"),
    category("smallTasks", "משימות קטנות", "Small tasks", "צעדי עבודה ברקע ומשימות קצרות", "Background steps and short tasks", false, "done"),
];

fn known(id: &str) -> Option<&'static Category> {
    NOTIFY_CATEGORIES.iter().find(|c| c.id == id)
}

fn saved(switches: Option<&Value>, id: &str) -> Option<bool> {
    match switches.and_then(|s| s.get(id)) {
        Some(Value::Bool(on)) => Some(*on),
        _ => None,
    }
}

/// `categoryReachesPhone`.
pub fn category_reaches_phone(id: &str, switches: Option<&Value>) -> bool {
    saved(switches, id).unwrap_or_else(|| known(id).is_some_and(|c| c.phone))
}

/// `categorySwitches`: all nine, defaults filled in.
pub fn category_switches(switches: Option<&Value>) -> Value {
    Value::Obj(NOTIFY_CATEGORIES.iter().map(|c| (c.id.to_string(), Value::Bool(category_reaches_phone(c.id, switches)))).collect())
}

/// `cleanCategorySwitches`: known ids with a yes or no.
pub fn clean_category_switches(body: &Value) -> Value {
    let Value::Obj(members) = body else { return Value::Obj(Vec::new()) };
    Value::Obj(members.iter().filter(|(k, v)| known(k).is_some() && matches!(v, Value::Bool(_))).cloned().collect())
}

fn is(note: &Value, key: &str) -> bool {
    note.get(key).is_some_and(truthy)
}

fn has_actions(note: &Value) -> bool {
    matches!(note.get("actions"), Some(Value::Arr(a)) if !a.is_empty())
}

/// `categoryOfNote`.
pub fn category_of_note(note: &Value) -> Option<&str> {
    if let Some(own) = note.get("category").and_then(Value::as_str).filter(|c| !c.is_empty()) {
        return Some(own);
    }
    let kind = note.get("kind").and_then(Value::as_str);
    if has_actions(note) || is(note, "question") {
        Some("approvals")
    } else if kind == Some("research") {
        Some("research")
    } else if kind == Some("code") {
        Some("tasks")
    } else if !is(note, "phone") {
        Some("smallTasks")
    } else {
        None
    }
}

/// `phoneWorthy`.
pub fn phone_worthy(note: &Value) -> bool {
    is(note, "phone") || has_actions(note) || is(note, "question") || note.get("kind").and_then(Value::as_str) == Some("research")
}

/// `phoneAllowed`.
pub fn phone_allowed(note: &Value, switches: Option<&Value>) -> bool {
    category_of_note(note).map_or_else(|| phone_worthy(note), |c| category_reaches_phone(c, switches))
}

/// `quietMutesNote`: inside the quiet hours only approvals and untagged alerts reach the phone.
pub fn quiet_mutes_note(note: &Value, quiet_hours: Option<&Value>, now: f64, zone: &dyn Zone) -> bool {
    let on = quiet_hours.is_some_and(|q| matches!(q.get("enabled"), Some(Value::Bool(true))));
    if !on || !in_window(quiet_hours, now, zone.offset_minutes(now) as i32) {
        return false;
    }
    category_of_note(note).is_some_and(|c| c != "approvals")
}
