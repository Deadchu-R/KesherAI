//! Domain types for Kesher Core.
//!
//! These types are pure domain models with no framework dependencies.
//! They derive `serde::Serialize`, `serde::Deserialize`, and `ts_rs::TS`
//! for end-to-end TypeScript binding generation.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// A unique identifier for a conversation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ConversationId(pub String);

/// Status of a backend service.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum ServiceStatus {
    Running,
    Stopped,
    Error,
}

/// Health check result from the core.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct HealthCheck {
    pub status: ServiceStatus,
    pub version: String,
    pub uptime_secs: u64,
}

impl HealthCheck {
    /// Create a new health check result.
    pub fn new(status: ServiceStatus, version: impl Into<String>, uptime_secs: u64) -> Self {
        Self {
            status,
            version: version.into(),
            uptime_secs,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn health_check_serializes() {
        let check = HealthCheck::new(ServiceStatus::Running, "0.1.0", 120);
        let json = serde_json::to_string(&check).unwrap();
        assert!(json.contains("Running"));
    }

    #[test]
    fn ts_bindings_export_path() {
        // Verify TS trait is implemented and export path is set
        let path = <HealthCheck as TS>::EXPORT_PATH;
        assert!(path.is_some());
    }
}