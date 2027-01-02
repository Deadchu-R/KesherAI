//! The text of the answer a model is writing, for a caller that looks at the chat instead of following its events. It
//! is held in memory only: the whole answer is the chat's `assistant` event.

use crate::agent::api::Event;
use crate::json::Value;

/// The pieces so far, of one turn.
#[derive(Default)]
pub(super) struct Writing {
    turn: f64,
    text: String,
}

impl Writing {
    /// Takes an event of the run: a piece is added, and the whole answer ends the pieces.
    pub(super) fn take(&mut self, event: &Event) {
        let turn = event.get("turn").and_then(Value::as_f64).unwrap_or_default();
        match event.kind() {
            "assistant_delta" => {
                if turn != self.turn {
                    (self.turn, self.text) = (turn, String::new());
                }
                self.text.push_str(event.get("text").and_then(Value::as_str).unwrap_or_default());
            }
            "assistant" => self.clear(),
            _ => {}
        }
    }

    pub(super) fn clear(&mut self) {
        self.text.clear();
    }

    /// `{turn, text}`; `None` when nothing is being written.
    pub(super) fn to_value(&self) -> Option<Value> {
        let members = [("turn", Value::number(self.turn)), ("text", Value::text(&self.text))];
        (!self.text.is_empty()).then(|| Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect()))
    }
}
