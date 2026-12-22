//! JSON-RPC 2.0 messages and the method router (transport-free, so it is tested without a socket).
//!
//! Spec: <https://www.jsonrpc.org/specification>. Supported: requests, notifications (no `id`, no reply),
//! batches (an array; an empty array is an invalid request), and the standard error codes.

use serde_json::{json, Map, Value};
use std::collections::HashMap;

/// Invalid JSON was received.
pub const PARSE_ERROR: i64 = -32700;
/// The JSON sent is not a valid request object.
pub const INVALID_REQUEST: i64 = -32600;
/// The method does not exist.
pub const METHOD_NOT_FOUND: i64 = -32601;
/// Invalid method parameters.
pub const INVALID_PARAMS: i64 = -32602;
/// Internal JSON-RPC error.
pub const INTERNAL_ERROR: i64 = -32603;

/// A JSON-RPC error object.
#[derive(Debug, Clone, PartialEq)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    pub data: Option<Value>,
}

impl RpcError {
    pub fn new(code: i64, message: impl Into<String>) -> Self {
        RpcError { code, message: message.into(), data: None }
    }

    /// Shorthand for an "invalid params" error.
    pub fn invalid_params(message: impl Into<String>) -> Self {
        RpcError::new(INVALID_PARAMS, message)
    }

    fn to_value(&self) -> Value {
        let mut obj = Map::new();
        obj.insert("code".into(), json!(self.code));
        obj.insert("message".into(), json!(self.message));
        if let Some(data) = &self.data {
            obj.insert("data".into(), data.clone());
        }
        Value::Object(obj)
    }
}

/// A method handler: gets `params` (or `Value::Null` when absent) and returns a result or an error.
pub type Handler = Box<dyn Fn(Value) -> Result<Value, RpcError> + Send + Sync>;

/// Maps method names to handlers.
#[derive(Default)]
pub struct Router {
    methods: HashMap<String, Handler>,
}

impl Router {
    pub fn new() -> Self {
        Router::default()
    }

    /// Registers `name`; a second registration of the same name replaces the first.
    pub fn method<F>(mut self, name: &str, handler: F) -> Self
    where
        F: Fn(Value) -> Result<Value, RpcError> + Send + Sync + 'static,
    {
        self.methods.insert(name.to_string(), Box::new(handler));
        self
    }

    /// Handles one framed message (one line of JSON). Returns the reply text, or `None` when there is
    /// nothing to send (a notification, or a batch of notifications only).
    pub fn handle_text(&self, text: &str) -> Option<String> {
        let reply = match serde_json::from_str::<Value>(text) {
            Err(_) => Some(error_response(Value::Null, &RpcError::new(PARSE_ERROR, "Parse error"))),
            Ok(Value::Array(items)) if items.is_empty() => {
                Some(error_response(Value::Null, &RpcError::new(INVALID_REQUEST, "Invalid Request")))
            }
            Ok(Value::Array(items)) => {
                let replies: Vec<Value> = items.into_iter().filter_map(|item| self.handle_value(item)).collect();
                if replies.is_empty() {
                    None
                } else {
                    Some(Value::Array(replies))
                }
            }
            Ok(single) => self.handle_value(single),
        };
        reply.map(|v| v.to_string())
    }

    /// Handles one request object.
    pub fn handle_value(&self, msg: Value) -> Option<Value> {
        let Value::Object(mut obj) = msg else {
            return Some(error_response(Value::Null, &RpcError::new(INVALID_REQUEST, "Invalid Request")));
        };
        let has_id = obj.contains_key("id");
        let id = obj.remove("id").unwrap_or(Value::Null);
        let id_ok = matches!(id, Value::Null | Value::String(_) | Value::Number(_));
        let version_ok = obj.get("jsonrpc").and_then(Value::as_str) == Some("2.0");
        let method = match obj.remove("method") {
            Some(Value::String(m)) => Some(m),
            _ => None,
        };
        let params = obj.remove("params").unwrap_or(Value::Null);
        let params_ok = matches!(params, Value::Null | Value::Array(_) | Value::Object(_));

        let (Some(method), true, true, true) = (method, id_ok, version_ok, params_ok) else {
            let reply_id = if id_ok { id } else { Value::Null };
            return Some(error_response(reply_id, &RpcError::new(INVALID_REQUEST, "Invalid Request")));
        };

        let outcome = match self.methods.get(&method) {
            Some(handler) => handler(params),
            None => Err(RpcError::new(METHOD_NOT_FOUND, "Method not found")),
        };
        if !has_id {
            return None; // a notification never gets a reply, not even an error
        }
        Some(match outcome {
            Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
            Err(err) => error_response(id, &err),
        })
    }
}

fn error_response(id: Value, err: &RpcError) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": err.to_value() })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn router() -> Router {
        Router::new()
            .method("ping", |_| Ok(json!("pong")))
            .method("sum", |p| {
                let arr = p.as_array().ok_or_else(|| RpcError::invalid_params("expected an array"))?;
                Ok(json!(arr.iter().filter_map(Value::as_i64).sum::<i64>()))
            })
    }

    fn call(text: &str) -> Value {
        serde_json::from_str(&router().handle_text(text).expect("a reply")).unwrap()
    }

    #[test]
    fn answers_a_request() {
        let r = call(r#"{"jsonrpc":"2.0","id":1,"method":"sum","params":[1,2,3]}"#);
        assert_eq!(r, json!({"jsonrpc":"2.0","id":1,"result":6}));
    }

    #[test]
    fn standard_errors() {
        assert_eq!(call("{oops")["error"]["code"], PARSE_ERROR);
        assert_eq!(call("[]")["error"]["code"], INVALID_REQUEST);
        assert_eq!(call(r#"{"id":1,"method":"ping"}"#)["error"]["code"], INVALID_REQUEST);
        assert_eq!(call(r#"{"jsonrpc":"2.0","id":2,"method":"nope"}"#)["error"]["code"], METHOD_NOT_FOUND);
        let bad = call(r#"{"jsonrpc":"2.0","id":"a","method":"sum","params":{"x":1}}"#);
        assert_eq!(bad["error"]["code"], INVALID_PARAMS);
        assert_eq!(bad["id"], "a");
    }

    #[test]
    fn notifications_get_no_reply() {
        assert_eq!(router().handle_text(r#"{"jsonrpc":"2.0","method":"ping"}"#), None);
        assert_eq!(router().handle_text(r#"[{"jsonrpc":"2.0","method":"ping"}]"#), None);
    }

    #[test]
    fn batch_replies_skip_notifications() {
        let r = call(r#"[{"jsonrpc":"2.0","id":1,"method":"ping"},{"jsonrpc":"2.0","method":"ping"},1]"#);
        let arr = r.as_array().unwrap();
        assert_eq!(arr.len(), 2);
        assert_eq!(arr[0]["result"], "pong");
        assert_eq!(arr[1]["error"]["code"], INVALID_REQUEST);
    }
}
