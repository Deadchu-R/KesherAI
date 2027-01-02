//! The app's system prompt for a hosted chat's runs: put before the conversation in each call of the chat's model, and
//! never saved with the chat. The app builds it, with the memory, skills and project instructions it may hold, and
//! sends it with each message, after its checks.

use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use crate::agent::api::{AgentMessage, ModelReply, ModelRequest, Role};
use crate::turns::chat_run::ChatModel;

use super::{locked, Inner, Sessions};

/// A model that is told `brief` before each conversation.
pub(super) struct Briefed<'a> {
    model: &'a dyn ChatModel,
    brief: Option<Arc<str>>,
}

impl Briefed<'_> {
    fn asked(&self, request: &ModelRequest) -> Option<ModelRequest> {
        let brief = self.brief.as_deref()?;
        let mut asked = request.clone();
        match asked.messages.first_mut().filter(|m| m.role == Role::System) {
            Some(first) => first.content = format!("{brief}\n\n{}", first.content),
            None => asked.messages.insert(0, AgentMessage { role: Role::System, content: brief.to_string(), tool_calls: None, tool_call_id: None, tool_name: None, images: None, original: None }),
        }
        Some(asked)
    }
}

impl ChatModel for Briefed<'_> {
    fn turn(&self, request: &ModelRequest, stop: &AtomicBool) -> Result<ModelReply, String> {
        self.model.turn(self.asked(request).as_ref().unwrap_or(request), stop)
    }
    fn turn_streaming(&self, request: &ModelRequest, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        self.model.turn_streaming(self.asked(request).as_ref().unwrap_or(request), stop, on_text)
    }
}

impl Inner {
    /// `model` as this chat's runs ask it.
    pub(super) fn briefed<'a>(&self, id: &str, model: &'a dyn ChatModel) -> Briefed<'a> {
        Briefed { model, brief: locked(&self.live).get(id).and_then(|l| l.brief.clone()) }
    }
}

impl Sessions {
    /// Sets the system prompt of the chat's next runs; none, or an empty one, takes it off.
    pub fn brief(&self, id: &str, system: Option<&str>) {
        locked(&self.0.live).entry(id.to_string()).or_default().brief = system.filter(|s| !s.is_empty()).map(Arc::from);
    }
}
