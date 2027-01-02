//! `kesher-tools`: the agent's tools (docs/KESHERD.md, stage 6b). They are written against `kesher-core`'s interfaces
//! (`agent::api`, `agent::command_api`, `tools_api`); the core never names this crate. The binary passes [`KesherTools`] to the
//! server; the rest is library only, like the rest of the agent port.
//!
//! - [`code_intel`]: the symbols of source files, and `/v1/code-intel`.
//! - [`documents`]: office, EPUB, LibreOffice and text files as text.
//! - [`pdf`]: PDF text and page pictures, over PDFium.
//! - [`registry`]: which tools a chat gets for its settings, with their schemas and prompt lines.
//! - [`system_tools`]: running commands and reading web pages.
//! - [`tools_files_rest`]: looking at a picture, sending a file, opening it in the chat.
//! - [`tools_read`]: the tools that only read files, documents and code.
//! - [`tools_build`]: a Python program packaged into one executable.
//! - [`tools_write`]: writing and editing files, with their undo records.
//! - [`unreal_check`]: the check of an Unreal C++ file after a write.
//! - [`web_parse`]: web pages as text, and search results.
//! - [`tools_search`]: searching the project's files, with [`js_pattern`] for the app's expressions.
//! - [`tool_set`]: several runners as one.

use kesher_core::tools_api::{AgentTools, CodeIntelRequest, CodeReader, DocumentReader, Sheet};

pub mod design_png;
pub mod image_progress;
pub mod chat_hosts;
pub mod chat_skills;
pub mod chat_web;
pub use kesher_core::tasks::{chat_code, chat_code_view};
pub mod code_intel;
pub mod connector_answer;
pub mod connector_query;
pub mod connector_text;
pub mod documents;
pub mod image_effect_tools;
pub mod pdf;
pub mod pictures;
pub mod design_thumbs;
pub mod image_ops;
pub mod image_tools;
pub mod texture_tools;
pub mod image_retouch_tools;
pub mod image_style_tools;
pub mod image_liquify_tools;
pub mod image_export_tools;
pub mod registry;
pub mod step_tiers_tools;
pub mod system_tools;
pub mod tool_exposure;
pub mod tools_build;
pub mod tools_write;
pub mod unreal_check;
pub mod web_parse;
pub mod calculate_tool;
pub mod status_surface_tools;
pub mod js_pattern;
pub mod tool_set;
pub mod tools_search;

/// The agent tools as the core asks for them.
#[derive(Debug)]
pub struct KesherTools;

impl CodeReader for KesherTools {
    fn symbols_with_lines(&self, text: &str, ext: &str, max: usize) -> Vec<(String, usize)> {
        code_intel::symbols_with_lines(text, ext, max)
    }

    fn code_intel(&self, request: &CodeIntelRequest) -> (u16, String) {
        code_intel::code_intel_reply(request)
    }
}

impl DocumentReader for KesherTools {
    fn sheets(&self, data: &[u8], max_rows: usize) -> Option<Vec<Sheet>> {
        documents::xlsx_sheets(data, max_rows).ok()
    }

    fn csv_rows(&self, text: &str, max_rows: usize, separator: Option<char>) -> (Vec<Vec<String>>, usize) {
        documents::csv_rows(text, max_rows, separator)
    }

    fn slides(&self, data: &[u8]) -> Option<Vec<String>> {
        documents::pptx_slides(data).ok()
    }

    fn pages(&self, data: &[u8], name: &str) -> Option<Vec<String>> {
        documents::document_text(data, name).ok().flatten().map(|d| d.pages)
    }
}

impl AgentTools for KesherTools {}
pub mod tool_router;
pub mod chat_tools_settings;
pub mod chat_tools_games;
pub mod chat_tools_quick;
pub mod chat_tools_work;
pub mod chat_tools_media;
pub mod chat_tools_media_2;
pub mod quick_named;
pub mod quick_ask;
pub mod quick_ask_2;
pub mod companion_status_tool;
pub mod tools_files_rest;
pub mod tools_read;
pub mod connector_code;
pub mod light_jobs_tools;
pub mod mcp_connector_tools;
pub mod vision_find_tools;
pub mod image_refine_tools;
