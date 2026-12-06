//! Tauri adapter crate for Kesher.
//!
//! This crate bridges kesher-core domain types to Tauri commands.
//! It re-exports core types and generates TypeScript bindings via ts-rs.

pub use kesher_core::*;

/// Generate TypeScript bindings for all exported types.
/// Called at build time to produce .ts files in the bindings directory.
pub fn export_bindings() {
    // Export all domain types from kesher-core
    <ConversationId as ts_rs::TS>::export_all().unwrap();
    <ServiceStatus as ts_rs::TS>::export_all().unwrap();
    <HealthCheck as ts_rs::TS>::export_all().unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn core_types_are_accessible() {
        let check = HealthCheck::new(ServiceStatus::Running, "0.1.0", 60);
        assert_eq!(check.status, ServiceStatus::Running);
    }
}