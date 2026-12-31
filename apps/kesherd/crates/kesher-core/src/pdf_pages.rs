//! PDF pages as pictures (R228, LIB-09): the decisions of `packages/core/src/pdf-pages.ts` — the size a page is drawn
//! at, the drawing script, which pages are wanted, and the first-page picture's cache — with the renderer behind a
//! trait (PDFium comes later, LIB-10). Nothing calls this yet.
//!
//! The golden cases in `tests/fixtures/pdf_pages.jsonl` (written by `packages/core/src/pdf-pages.identity.test.ts`)
//! keep the answers equal to the TypeScript's.

use std::collections::{HashMap, VecDeque};

/// A page is drawn at most this many times as tall as it is wide asked for: a very tall page is drawn narrower.
pub const MAX_TALL: f64 = 4.0;

/// A larger PDF gets no page picture (the whole file is read into memory to draw it).
pub const PAGE_PICTURE_LIMIT: u64 = 50 * 1024 * 1024;

/// The size a page is drawn at for a target width (keeps the page's own ratio; a very tall page comes out narrower).
/// `None` when the page has no size.
pub fn page_render_size(page_width: f64, page_height: f64, width: f64) -> Option<(u32, u32)> {
    // A NaN is not above zero either, as in the TypeScript.
    let positive = |x: f64| x > 0.0;
    if !positive(page_width) || !positive(page_height) || !positive(width) {
        return None;
    }
    let w = width.min(width * MAX_TALL * page_width / page_height).floor().max(1.0);
    let h = (page_height * w / page_width).floor().max(1.0);
    Some((w as u32, h as u32))
}

/// `Math.max(1, Math.floor(x))`, with JavaScript's `Math.max` giving `NaN` when either side is `NaN`.
fn floor_at_least_one(x: f64) -> f64 {
    let f = x.floor();
    if f.is_nan() { f64::NAN } else { f.max(1.0) }
}

/// A number as JavaScript writes it in a template: `NaN`, `Infinity`, or the shortest decimal.
fn js_number(x: f64) -> String {
    if x.is_nan() {
        "NaN".to_string()
    } else if x == f64::INFINITY {
        "Infinity".to_string()
    } else if x == f64::NEG_INFINITY {
        "-Infinity".to_string()
    } else if x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_992.0 {
        format!("{}", x as i64)
    } else {
        kesher_base::json::Value::number(x).write()
    }
}

/// The PowerShell script that draws the pages. Only integers are put into it; the file and the output folder reach it
/// through the environment (KESHER_PDF, KESHER_OUT).
pub fn render_script(max: f64, only: Option<&[f64]>, width: f64) -> String {
    let most = floor_at_least_one(max);
    let w = floor_at_least_one(width);
    let ids = match only {
        Some(only) => {
            let mut picked: Vec<i64> = only
                .iter()
                .filter(|p| p.is_finite() && p.fract() == 0.0 && **p >= 1.0)
                .map(|p| *p as i64 - 1)
                .collect();
            picked.truncate(slice_end(most, picked.len()));
            if picked.is_empty() {
                "-1".to_string()
            } else {
                picked.iter().map(i64::to_string).collect::<Vec<_>>().join(",")
            }
        }
        None => "0..($n-1)".to_string(),
    };
    let parts: Vec<String> = vec![
        "$ErrorActionPreference='Stop'".to_string(),
        "Add-Type -AssemblyName System.Runtime.WindowsRuntime".to_string(),
        "$m=[System.WindowsRuntimeSystemExtensions].GetMethods()|?{$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1}".to_string(),
        "$asOp=($m|?{$_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'})[0]".to_string(),
        "$asAct=($m|?{$_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'})[0]".to_string(),
        "function Await($op,$t){$task=$asOp.MakeGenericMethod($t).Invoke($null,@($op));$task.Wait(-1)|Out-Null;$task.Result}".to_string(),
        "function AwaitA($a){$task=$asAct.Invoke($null,@($a));$task.Wait(-1)|Out-Null}".to_string(),
        "[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]|Out-Null".to_string(),
        "[Windows.Storage.StorageFolder,Windows.Storage,ContentType=WindowsRuntime]|Out-Null".to_string(),
        "[Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]|Out-Null".to_string(),
        "[Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]|Out-Null".to_string(),
        "[Windows.Data.Pdf.PdfPageRenderOptions,Windows.Data.Pdf,ContentType=WindowsRuntime]|Out-Null".to_string(),
        "$f=Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:KESHER_PDF)) ([Windows.Storage.StorageFile])".to_string(),
        "$doc=Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($f)) ([Windows.Data.Pdf.PdfDocument])".to_string(),
        "$dir=Await ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync($env:KESHER_OUT)) ([Windows.Storage.StorageFolder])".to_string(),
        format!("$n=[Math]::Min([int]$doc.PageCount,{})", js_number(most)),
        format!("$ids=@({ids})"),
        foreach_line(&js_number(w)),
        "[Console]::Out.Write([string]$doc.PageCount)".to_string(),
    ];
    parts.join(";")
}

/// The `foreach` line of the drawing script, with the floored width and `MAX_TALL` put in.
fn foreach_line(w: &str) -> String {
    "foreach($i in $ids){if($i -lt 0 -or $i -ge [int]$doc.PageCount){continue};$p=$doc.GetPage($i);$o=[Windows.Data.Pdf.PdfPageRenderOptions]::new();$w=[double]$p.Size.Width;if($w -gt 0){$h=[double]$p.Size.Height;$dw=[double]__W__;if($h -gt 0){$dw=[Math]::Max(1.0,[Math]::Min($dw,[Math]::Floor($dw*__T__*$w/$h)))};$o.DestinationWidth=[uint32]$dw;$o.DestinationHeight=[uint32][Math]::Max(1.0,[Math]::Floor($h*$dw/$w))};$out=Await ($dir.CreateFileAsync(\"p$i.png\",[Windows.Storage.CreationCollisionOption]::ReplaceExisting)) ([Windows.Storage.StorageFile]);$s=Await ($out.OpenAsync([Windows.Storage.FileAccessMode]::ReadWrite)) ([Windows.Storage.Streams.IRandomAccessStream]);AwaitA ($p.RenderToStreamAsync($s,$o));$s.Dispose();$p.Dispose()}"
        .replace("__W__", w)
        .replace("__T__", &js_number(MAX_TALL))
}

/// `Array.prototype.slice(0, end)`'s end: truncated toward zero, `NaN` and negatives give 0, past the end gives the length.
fn slice_end(end: f64, len: usize) -> usize {
    if end.is_nan() || end <= 0.0 {
        0
    } else if end >= len as f64 {
        len
    } else {
        end.trunc() as usize
    }
}

/// The 1-based page numbers `renderPdfPages` asks for: the router's list (whole numbers, in range) or the first pages.
pub fn wanted_pages(only: Option<&[f64]>, total: usize, max: f64) -> Vec<usize> {
    match only {
        Some(only) => {
            let picked: Vec<usize> = only
                .iter()
                .filter(|p| p.is_finite() && p.fract() == 0.0 && **p >= 1.0 && **p <= total as f64)
                .map(|p| *p as usize)
                .collect();
            let keep = slice_end(max, picked.len());
            picked.into_iter().take(keep).collect()
        }
        None => {
            let n = if max.is_nan() { 0.0 } else { (total as f64).min(max) };
            let n = if n.is_nan() || n <= 0.0 { 0 } else if n >= usize::MAX as f64 { usize::MAX } else { n.trunc() as usize };
            (1..=n).collect()
        }
    }
}

/// The page count the script printed: a whole number of at least 1, or `None` when it is not.
pub fn parse_total(out: &str) -> Option<usize> {
    let total: f64 = out.trim().parse().ok()?;
    if total.is_finite() && total.fract() == 0.0 && total >= 1.0 {
        Some(total as usize)
    } else {
        None
    }
}

/// What one run of the drawing script left behind: its printed page count and the pictures it wrote, by 0-based page.
#[derive(Debug, Clone, PartialEq)]
pub struct RenderRun {
    /// The script's printed page count, as text.
    pub stdout: String,
    /// The pictures written, by 0-based page number.
    pub files: Vec<(usize, Vec<u8>)>,
}

/// Draws PDF pages as PNG pictures. The Windows reader behind this comes later (LIB-10).
pub trait PdfRenderer {
    /// Runs the script for `pdf` and returns what it left behind, or `None` when it cannot run.
    fn render(&self, pdf: &[u8], script: &str, timeout_ms: f64) -> Option<RenderRun>;
}

/// The pictures drawn, the page count and the drawn page numbers.
#[derive(Debug, Clone, PartialEq)]
pub struct RenderedPages {
    /// The pictures, in the order of `numbers`.
    pub pages: Vec<Vec<u8>>,
    /// The document's page count.
    pub total: usize,
    /// The 1-based numbers of the pages in `pages`.
    pub numbers: Vec<usize>,
}

/// Draws PDF pages as PNG pictures with the renderer (Windows only, as in the TypeScript).
pub fn render_pdf_pages(renderer: &dyn PdfRenderer, pdf: &[u8], max: f64, only: Option<&[f64]>, width: f64, timeout_ms: f64) -> Option<RenderedPages> {
    if std::env::consts::OS != "windows" {
        return None;
    }
    let run = renderer.render(pdf, &render_script(max, only, width), timeout_ms)?;
    let total = parse_total(&run.stdout)?;
    let mut pages = Vec::new();
    let mut numbers = Vec::new();
    for n in wanted_pages(only, total, max) {
        if let Some((_, png)) = run.files.iter().find(|(i, _)| *i == n - 1) {
            pages.push(png.clone());
            numbers.push(n);
        }
    }
    if pages.is_empty() {
        return None;
    }
    Some(RenderedPages { pages, total, numbers })
}

/// Whether a file may get a page picture: a file, and no larger than [`PAGE_PICTURE_LIMIT`].
pub fn picture_limit_ok(is_file: bool, size: u64) -> bool {
    is_file && size <= PAGE_PICTURE_LIMIT
}

/// The cache key of a file: its path, size and last change, as in the TypeScript.
pub fn first_page_key(file: &str, size: u64, mtime_ms: f64) -> String {
    format!("{file}\n{size}\n{}", js_number(mtime_ms))
}

/// The last few first-page pictures, kept while the file is unchanged (the most recent 16).
pub struct FirstPageCache {
    order: VecDeque<String>,
    pictures: HashMap<String, Option<Vec<u8>>>,
}

impl Default for FirstPageCache {
    fn default() -> Self {
        Self::new()
    }
}

impl FirstPageCache {
    /// An empty cache.
    pub fn new() -> Self {
        Self { order: VecDeque::new(), pictures: HashMap::new() }
    }

    /// The picture kept for `key`, when there is one.
    pub fn get(&self, key: &str) -> Option<&Option<Vec<u8>>> {
        self.pictures.get(key)
    }

    /// Keeps `picture` for `key`, dropping the oldest entry when more than 16 are kept.
    pub fn put(&mut self, key: String, picture: Option<Vec<u8>>) {
        if !self.pictures.contains_key(&key) {
            self.order.push_back(key.clone());
        }
        self.pictures.insert(key, picture);
        if self.pictures.len() > 16 {
            if let Some(oldest) = self.order.pop_front() {
                self.pictures.remove(&oldest);
            }
        }
    }
}

/// Page 1 of a PDF file as a small PNG for a file card: drawn once per unchanged file, through the cache.
pub fn first_page_picture(
    renderer: &dyn PdfRenderer,
    file: &str,
    is_file: bool,
    size: u64,
    mtime_ms: f64,
    read_file: impl FnOnce() -> Option<Vec<u8>>,
    cache: &mut FirstPageCache,
) -> Option<Vec<u8>> {
    if !picture_limit_ok(is_file, size) {
        return None;
    }
    let key = first_page_key(file, size, mtime_ms);
    if let Some(picture) = cache.get(&key) {
        return picture.clone();
    }
    let picture = read_file().and_then(|pdf| render_pdf_pages(renderer, &pdf, 1.0, Some(&[1.0]), 720.0, 30_000.0)).and_then(|r| r.pages.into_iter().next());
    cache.put(key, picture.clone());
    picture
}
