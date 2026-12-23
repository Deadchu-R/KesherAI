//! One module per endpoint. Do not list them here: `build.rs` picks up every `.rs` file in this folder and builds the
//! routing table from each one's `ENDPOINT` (docs/KESHERD.md, "Adding an endpoint").

include!(concat!(env!("OUT_DIR"), "/endpoints.rs"));
