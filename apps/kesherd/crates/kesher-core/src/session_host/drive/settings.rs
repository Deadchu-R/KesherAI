//! A change of a hosted chat's settings (its mode, its web settings), also while a run of it goes.

use crate::json::Value;

use super::{Answer, Sessions};

impl Sessions {
    /// Sets members of the chat's record; a `null` takes the member off. The caller names which members may change.
    pub fn set_members(&self, id: &str, members: Vec<(String, Value)>) -> Answer {
        let (nulls, set): (Vec<_>, Vec<_>) = members.into_iter().partition(|(_, value)| *value == Value::Null);
        let nulls = nulls.into_iter().map(|(key, _)| Value::Str(key)).collect();
        self.0.route(id, vec![("cmd", Value::text("set")), ("members", Value::Obj(set)), ("nulls", Value::Arr(nulls))])
    }
}
