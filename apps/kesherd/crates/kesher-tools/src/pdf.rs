//! PDF text and page pictures (RUST_SPLIT LIB-10): [`PdfEngine`] opens a document, [`PdfiumEngine`] is the engine over
//! `pdfium-render`, and no other module names that crate. PDFium is a separate program library, loaded from the path
//! given (`kesher_core::pdfium_fetch` puts it there) and never looked for anywhere else.
//!
//! Callers read text with [`page_text`], not [`PdfDoc::raw_text`]: PDFium gives Hebrew in reading order but may give
//! the brackets of a right-to-left line mirrored.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use pdfium_render::prelude::{PdfDocument, PdfRenderConfig, Pdfium, PdfiumError, PdfiumInternalError};

use crate::pictures::{Format, Picture};

/// The largest file opened: it is held in memory as a whole.
pub const MAX_PDF: usize = 256 << 20;
/// The widest page picture drawn.
pub const MAX_WIDTH: u32 = 4096;
/// pdf-pages.ts `MAX_TALL`: a very tall page is drawn narrower.
const MAX_TALL: f64 = 4.0;

const NOT_A_PDF: &str = "This is not a PDF file that can be read.";
const LOCKED: &str = "This PDF is locked with a password.";
const TOO_BIG: &str = "The PDF file is too big.";
const NO_PAGE: &str = "The PDF has no such page.";
const UNREADABLE_PAGE: &str = "This page of the PDF could not be read.";

/// What opens PDF files.
pub trait PdfEngine {
    /// Opens a document held in memory.
    ///
    /// # Errors
    /// A file that is not a PDF, is locked or is too big.
    fn open(&self, data: &[u8]) -> Result<Box<dyn PdfDoc + '_>, &'static str>;
}

/// One open document. Pages are counted from 0.
pub trait PdfDoc {
    fn page_count(&self) -> usize;

    /// The page's width and height in points.
    ///
    /// # Errors
    /// No such page.
    fn page_size(&self, page: usize) -> Result<(f32, f32), &'static str>;

    /// The page's text exactly as the engine gives it.
    ///
    /// # Errors
    /// No such page, or its text cannot be read.
    fn raw_text(&self, page: usize) -> Result<String, &'static str>;

    /// The page drawn at exactly `width × height` pixels, on white.
    ///
    /// # Errors
    /// No such page, or it cannot be drawn.
    fn render(&self, page: usize, width: u32, height: u32) -> Result<Picture, &'static str>;
}

/// The page's text, with the brackets of its Hebrew lines the right way round.
///
/// # Errors
/// As [`PdfDoc::raw_text`].
pub fn page_text(doc: &dyn PdfDoc, page: usize) -> Result<String, &'static str> {
    Ok(fix_mirrored_brackets(&doc.raw_text(page)?))
}

/// The page as a PNG about `width` pixels wide, keeping the page's ratio (pdf-pages.ts `pageRenderSize`).
///
/// # Errors
/// No such page, a page with no size, or one that cannot be drawn.
pub fn page_png(doc: &dyn PdfDoc, page: usize, width: u32) -> Result<Vec<u8>, &'static str> {
    let (page_width, page_height) = doc.page_size(page)?;
    let (width, height) = render_size(f64::from(page_width), f64::from(page_height), width.min(MAX_WIDTH)).ok_or(UNREADABLE_PAGE)?;
    doc.render(page, width, height)?.encode(Format::Png)
}

fn render_size(page_width: f64, page_height: f64, width: u32) -> Option<(u32, u32)> {
    if !(page_width > 0.0 && page_height > 0.0 && width > 0) {
        return None;
    }
    let width = f64::from(width);
    let w = width.min(width * MAX_TALL * page_width / page_height).floor().max(1.0);
    let h = (page_height * w / page_width).floor().max(1.0);
    // A page far wider than tall keeps a height of 1; a huge ratio the other way is bounded by `MAX_TALL` above.
    Some((w as u32, h.min(f64::from(MAX_WIDTH) * MAX_TALL) as u32))
}

/// Swaps the brackets of a line with Hebrew back when they read better swapped. A line that already reads well is
/// kept, so text whose brackets came out right is not touched.
pub fn fix_mirrored_brackets(text: &str) -> String {
    text.split_inclusive('\n')
        .map(|line| {
            if !line.chars().any(|c| ('\u{0590}'..='\u{05FF}').contains(&c) || ('\u{FB1D}'..='\u{FB4F}').contains(&c)) {
                return line.to_string();
            }
            let swapped: String = line.chars().map(mirror).collect();
            if oddities(&swapped) < oddities(line) {
                swapped
            } else {
                line.to_string()
            }
        })
        .collect()
}

fn mirror(c: char) -> char {
    match c {
        '(' => ')',
        ')' => '(',
        '[' => ']',
        ']' => '[',
        '{' => '}',
        '}' => '{',
        other => other,
    }
}

/// How wrong a line's brackets look: two points for each one without its partner, one for each that stands the wrong
/// way round between a word and a space (`שלום (` or `) שלום`).
fn oddities(line: &str) -> usize {
    let chars: Vec<char> = line.trim_end_matches(['\r', '\n']).chars().collect();
    let space = |c: Option<&char>| c.is_none_or(|c| c.is_whitespace());
    let (mut open, mut score) = (Vec::new(), 0);
    for (i, &c) in chars.iter().enumerate() {
        let before = i.checked_sub(1).and_then(|i| chars.get(i));
        let after = chars.get(i + 1);
        match c {
            '(' | '[' | '{' => {
                open.push(mirror(c));
                score += usize::from(!space(before) && space(after));
            }
            ')' | ']' | '}' => {
                if open.last() == Some(&c) {
                    open.pop();
                } else {
                    score += 2;
                }
                score += usize::from(space(before) && !space(after));
            }
            _ => {}
        }
    }
    score + open.len() * 2
}

/// The loaded library. A process can load only one, and it stays loaded.
static LIBRARY: Mutex<Option<(PathBuf, &'static Pdfium)>> = Mutex::new(None);
/// PDFium is not thread safe: one piece of work on it at a time.
static WORK: Mutex<()> = Mutex::new(());

fn working() -> MutexGuard<'static, ()> {
    WORK.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The engine over the PDFium library.
#[derive(Debug)]
pub struct PdfiumEngine {
    pdfium: &'static Pdfium,
}

impl PdfiumEngine {
    /// Loads the library file at `path`, or takes it as already loaded.
    ///
    /// # Errors
    /// A path that is not absolute or not a file (no search of the system's folders follows), a file that is not the
    /// PDFium this build reads, or another file than the one loaded before.
    pub fn load(path: &Path) -> Result<PdfiumEngine, String> {
        let shown = path.display();
        if !path.is_absolute() || !path.is_file() {
            return Err(format!("PDF reading needs the PDFium library, and there is none at {shown}. It has to be downloaded first."));
        }
        let mut library = LIBRARY.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((loaded, pdfium)) = library.as_ref() {
            return if loaded == path { Ok(PdfiumEngine { pdfium }) } else { Err(format!("another PDFium library is already loaded than {shown}; restart to change it")) };
        }
        let _work = working();
        let bindings = Pdfium::bind_to_library(path).map_err(|_| format!("the PDFium library at {shown} could not be loaded: it is damaged, or made for another computer or version"))?;
        let pdfium: &'static Pdfium = Box::leak(Box::new(Pdfium::new(bindings)));
        *library = Some((path.to_path_buf(), pdfium));
        Ok(PdfiumEngine { pdfium })
    }
}

impl PdfEngine for PdfiumEngine {
    fn open(&self, data: &[u8]) -> Result<Box<dyn PdfDoc + '_>, &'static str> {
        if data.len() > MAX_PDF {
            return Err(TOO_BIG);
        }
        let _work = working();
        let document = self.pdfium.load_pdf_from_byte_vec(data.to_vec(), None).map_err(|e| match e {
            PdfiumError::PdfiumLibraryInternalError(PdfiumInternalError::PasswordError) => LOCKED,
            _ => NOT_A_PDF,
        })?;
        Ok(Box::new(PdfiumDoc(Some(document))))
    }
}

/// An open PDFium document; `None` only while it is being closed.
struct PdfiumDoc(Option<PdfDocument<'static>>);

impl Drop for PdfiumDoc {
    fn drop(&mut self) {
        let _work = working();
        self.0 = None;
    }
}

impl PdfiumDoc {
    /// Runs `work` on a page, with the library to itself.
    fn on_page<T>(&self, page: usize, work: impl FnOnce(&pdfium_render::prelude::PdfPage<'_>) -> Result<T, &'static str>) -> Result<T, &'static str> {
        let _work = working();
        let index = i32::try_from(page).map_err(|_| NO_PAGE)?;
        let found = self.0.as_ref().ok_or(NO_PAGE)?.pages().get(index).map_err(|_| NO_PAGE)?;
        work(&found)
    }
}

impl PdfDoc for PdfiumDoc {
    fn page_count(&self) -> usize {
        let _work = working();
        self.0.as_ref().map_or(0, |d| usize::try_from(d.pages().len()).unwrap_or(0))
    }

    fn page_size(&self, page: usize) -> Result<(f32, f32), &'static str> {
        self.on_page(page, |p| Ok((p.width().value, p.height().value)))
    }

    fn raw_text(&self, page: usize) -> Result<String, &'static str> {
        self.on_page(page, |p| p.text().map(|t| t.all()).map_err(|_| UNREADABLE_PAGE))
    }

    fn render(&self, page: usize, width: u32, height: u32) -> Result<Picture, &'static str> {
        if width == 0 || height == 0 || width > MAX_WIDTH || height > MAX_WIDTH * MAX_TALL as u32 {
            return Err(UNREADABLE_PAGE);
        }
        let config = PdfRenderConfig::new().set_fixed_size(width as i32, height as i32);
        self.on_page(page, |p| {
            let rgba = p.render_with_config(&config).map_err(|_| UNREADABLE_PAGE)?.as_rgba_bytes();
            if rgba.len() != width as usize * height as usize * 4 {
                return Err(UNREADABLE_PAGE);
            }
            Ok(Picture { width, height, rgba })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pictures;

    /// A stand-in engine: each page is its raw text, 200 × 100 points; `%PDF` opens it.
    struct Fake(Vec<&'static str>);

    struct FakeDoc<'a>(&'a [&'static str]);

    impl PdfEngine for Fake {
        fn open(&self, data: &[u8]) -> Result<Box<dyn PdfDoc + '_>, &'static str> {
            if !data.starts_with(b"%PDF") {
                return Err(NOT_A_PDF);
            }
            Ok(Box::new(FakeDoc(&self.0)))
        }
    }

    impl PdfDoc for FakeDoc<'_> {
        fn page_count(&self) -> usize {
            self.0.len()
        }
        fn page_size(&self, page: usize) -> Result<(f32, f32), &'static str> {
            self.0.get(page).map(|_| (200.0, 100.0)).ok_or(NO_PAGE)
        }
        fn raw_text(&self, page: usize) -> Result<String, &'static str> {
            self.0.get(page).map(|t| (*t).to_string()).ok_or(NO_PAGE)
        }
        fn render(&self, page: usize, width: u32, height: u32) -> Result<Picture, &'static str> {
            self.page_size(page)?;
            Ok(Picture { width, height, rgba: vec![255; (width * height * 4) as usize] })
        }
    }

    #[test]
    fn mirrored_brackets_of_hebrew_lines_are_turned_back() {
        let engine = Fake(vec!["שלום )עולם( וגם ]כאן[\r\nא( סעיף ראשון\n)שורה שנפתחת\nוכאן נסגרת(\n"]);
        let doc = engine.open(b"%PDF-1.7").unwrap();
        assert_eq!(page_text(doc.as_ref(), 0).unwrap(), "שלום (עולם) וגם [כאן]\r\nא) סעיף ראשון\n(שורה שנפתחת\nוכאן נסגרת)\n");
        assert_eq!(page_text(doc.as_ref(), 1), Err(NO_PAGE));
    }

    #[test]
    fn brackets_that_read_well_and_lines_without_hebrew_are_kept() {
        for good in ["שלום (עולם) [1]", "א) סעיף", "(פתיחה בלבד", "סגירה בלבד)", "נקודה (א) ועוד (ב).", "plain )text( here", ") (", ""] {
            assert_eq!(fix_mirrored_brackets(good), good);
        }
        assert_eq!(fix_mirrored_brackets("ראו )Smith, 2020(."), "ראו (Smith, 2020).");
    }

    #[test]
    fn a_page_picture_keeps_the_ratio() {
        let engine = Fake(vec![""]);
        let doc = engine.open(b"%PDF").unwrap();
        assert_eq!(pictures::size(&page_png(doc.as_ref(), 0, 720).unwrap()), Ok((720, 360)));
        assert!(page_png(doc.as_ref(), 0, 0).is_err());
        assert_eq!(page_png(doc.as_ref(), 3, 720), Err(NO_PAGE));
        assert_eq!(render_size(100.0, 1000.0, 1000), Some((400, 4000)));
        assert_eq!(render_size(0.0, 10.0, 100), None);
        assert_eq!(render_size(f64::NAN, 10.0, 100), None);
    }

    #[test]
    fn a_missing_or_broken_library_is_a_clear_error() {
        let folder = std::env::temp_dir().join(format!("kesherd-pdfium-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("libpdfium.so");
        let missing = PdfiumEngine::load(&file).unwrap_err();
        assert!(missing.contains("needs the PDFium library") && missing.contains("downloaded"), "{missing}");
        assert!(PdfiumEngine::load(Path::new("libpdfium.so")).unwrap_err().contains("needs the PDFium library"));
        std::fs::write(&file, b"not a library").unwrap();
        let broken = PdfiumEngine::load(&file).unwrap_err();
        std::fs::remove_dir_all(&folder).unwrap();
        assert!(broken.contains("could not be loaded"), "{broken}");
    }
}
