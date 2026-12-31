//! The `refine_edge` tool and its raw RGBA refinement.

pub const MAX_BRUSH_POINTS: usize = 2000;
pub const MAX_REFINE_PIXELS: u64 = 12_000_000;
pub const REFINE_EDGE_NOTE: &str = "refine_edge cleans the soft or jagged edge of a cut-out picture with transparency (radius, detail, shift, contrast, decontaminate; optionally only where a brush stroke passed) and saves a new picture; the user can do the same in the picture editor (Layer > Refine edge).";

const ASSET_FILE_MAX: usize = 40 * 1024 * 1024;
const MAX_RADIUS: f64 = 64.0;
