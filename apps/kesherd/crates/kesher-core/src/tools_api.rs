//! What the core asks of the agent tools (docs/KESHERD.md, stage 6b). The core never names them: the binary passes an
//! implementation to [`crate::server::ServiceStatus::tools`], and without one the routes that need it are left to the app.

use std::fmt::Debug;
use std::path::PathBuf;

use crate::protocol::Request;

/// Which tool to answer, checked.
#[derive(Debug, PartialEq)]
pub struct CodeIntelRequest {
    /// `code_map`, `find_symbol` or `find_assets`.
    pub tool: String,
    /// The project, a full path.
    pub root: PathBuf,
    /// `code_map`: the folder to map, a full path (default: the project). The caller has checked it.
    pub under: Option<PathBuf>,
    /// `code_map`: the task's words. `find_symbol`: the name. `find_assets`: what to look for.
    pub query: String,
}

impl CodeIntelRequest {
    /// Reads `tool`, `root`, `under` and `query`; the error is the fixed text of a 400.
    pub fn from_request(req: &Request) -> Result<Self, &'static str> {
        let tool = req.query_value("tool").filter(|t| ["code_map", "find_symbol", "find_assets"].contains(&t.as_str())).ok_or("tool must be code_map, find_symbol or find_assets")?;
        let root = req.query_value("root").map(PathBuf::from).filter(|p| p.is_absolute()).ok_or("root must be a full path")?;
        let under = req.query_value("under").filter(|u| !u.is_empty()).map(PathBuf::from);
        if under.as_ref().is_some_and(|u| !u.is_absolute()) {
            return Err("under must be a full path");
        }
        Ok(CodeIntelRequest { tool, root, under, query: req.query_value("query").unwrap_or_default() })
    }
}

/// One sheet as rows of cell text.
#[derive(Debug, Clone, PartialEq)]
pub struct Sheet {
    /// The sheet's name.
    pub name: String,
    /// The cells.
    pub rows: Vec<Vec<String>>,
    /// Rows left out (over the limit).
    pub more: usize,
}

/// Reads source code.
pub trait CodeReader {
    /// The symbols of a file with this extension (`.ts`), with their lines, at most `max`.
    fn symbols_with_lines(&self, text: &str, ext: &str, max: usize) -> Vec<(String, usize)>;
    /// The status and body that answer a code intelligence request.
    fn code_intel(&self, request: &CodeIntelRequest) -> (u16, String);
}

/// Reads office and text documents. `None` is a file it cannot read.
pub trait DocumentReader {
    /// A workbook's sheets, at most `max_rows` rows each.
    fn sheets(&self, data: &[u8], max_rows: usize) -> Option<Vec<Sheet>>;
    /// The rows of CSV text, at most `max_rows`, and how many were left out.
    fn csv_rows(&self, text: &str, max_rows: usize, separator: Option<char>) -> (Vec<Vec<String>>, usize);
    /// The text of each slide of a presentation.
    fn slides(&self, data: &[u8]) -> Option<Vec<String>>;
    /// A document's text by page; `None` also for a PDF or Word file, which the app reads.
    fn pages(&self, data: &[u8], name: &str) -> Option<Vec<String>>;
}

/// Everything the core asks of the agent tools.
pub trait AgentTools: CodeReader + DocumentReader + Debug + Send + Sync {}
