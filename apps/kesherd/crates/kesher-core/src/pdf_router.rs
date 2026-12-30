//! Route extracted PDF text and identify pages that need to be read as images.

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js::{self, pattern};
use kesher_base::json::Value;
use std::collections::HashMap;
use std::sync::LazyLock;

pub const MIN_TEXT_CHARS: usize = 40;
pub const MAX_IMAGE_PAGES: usize = 15;
const MIN_WORD_SHARE: f64 = 0.6;

// JavaScript's `\\s` includes the BOM and excludes NEL (U+0085).
const SPACE: &str = r"[\t-\r \x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]";
static SPACES: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(&format!("{SPACE}+"), false));
static WORD: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"[\p{L}\p{N}]", false));
static CR: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"\r", false));
static HYPHEN: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"(\p{L})-\n(\p{Ll})", false));
static PUNCTUATION: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"[.:;,،。]$", false));
static HEADING_LIST: LazyLock<RegexMatcher> =
    LazyLock::new(|| pattern(&format!(r"^[-*•0-9]+[.)]?{SPACE}"), false));
static LIST: LazyLock<RegexMatcher> =
    LazyLock::new(|| pattern(&format!(r"^([-*•]|[0-9]+[.)]){SPACE}"), false));
static MARK: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"^— [0-9]+ —\n", false));
// Check the suffix separately to implement the JavaScript lookahead.
static NEWLINE: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"\n", false));

/// The routing decision, including the reason when a picture is needed.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PageKind {
    Text,
    NoText,
    Garbled,
}

impl PageKind {
    fn fields(self) -> Vec<(String, Value)> {
        let (kind, why) = match self {
            Self::Text => ("text", None),
            Self::NoText => ("image", Some("no-text")),
            Self::Garbled => ("image", Some("garbled")),
        };
        let mut fields = vec![("kind".into(), Value::text(kind))];
        if let Some(why) = why {
            fields.push(("why".into(), Value::text(why)));
        }
        fields
    }

    /// The decision in the TypeScript wire format.
    pub fn to_json(self) -> Value {
        Value::Obj(self.fields())
    }
}

/// One page's decision, with a one-based page number and UTF-16 character count.
#[derive(Debug, Eq, PartialEq)]
pub struct PagePlan {
    pub n: usize,
    pub chars: usize,
    pub kind: PageKind,
}

/// The text pages and picture budget for a PDF.
#[derive(Debug, Eq, PartialEq)]
pub struct PdfPlan {
    pub file_id: String,
    pub pages: Vec<PagePlan>,
    pub image_pages: Vec<usize>,
    pub skipped: usize,
    pub markdown: String,
}

impl PdfPlan {
    /// Serialize fields in the order used by TypeScript's JSON.stringify.
    pub fn to_json(&self) -> Value {
        let pages = self
            .pages
            .iter()
            .map(|page| {
                let mut fields = vec![
                    ("n".into(), Value::number(page.n as f64)),
                    ("chars".into(), Value::number(page.chars as f64)),
                ];
                fields.extend(page.kind.fields());
                Value::Obj(fields)
            })
            .collect();
        Value::Obj(vec![
            ("fileId".into(), Value::text(&self.file_id)),
            ("pages".into(), Value::Arr(pages)),
            (
                "imagePages".into(),
                Value::Arr(
                    self.image_pages
                        .iter()
                        .map(|&n| Value::number(n as f64))
                        .collect(),
                ),
            ),
            ("skipped".into(), Value::number(self.skipped as f64)),
            ("markdown".into(), Value::text(&self.markdown)),
        ])
    }
}

/// Return the stable ID for the PDF's bytes.
pub fn file_id_of(data: &[u8]) -> String {
    format!("f_{}", &crate::hash::sha256(data)[..24])
}

/// Classify a page's extracted text using JavaScript's UTF-16 length.
pub fn classify_page(text: &str) -> PageKind {
    let text = replace_matches(&SPACES, text, |_| String::new());
    let length = js::len(&text);
    if length < MIN_TEXT_CHARS {
        return PageKind::NoText;
    }
    if count_matches(&WORD, &text) as f64 / (length as f64) < MIN_WORD_SHARE {
        PageKind::Garbled
    } else {
        PageKind::Text
    }
}

fn replace_matches(
    matcher: &RegexMatcher,
    text: &str,
    replacement: impl Fn(&str) -> String,
) -> String {
    let mut output = String::new();
    let mut start = 0;
    matcher
        .find_iter(text.as_bytes(), |found| {
            output.push_str(&text[start..found.start()]);
            output.push_str(&replacement(&text[found.start()..found.end()]));
            start = found.end();
            true
        })
        .expect("fixed replacement pattern");
    output.push_str(&text[start..]);
    output
}

fn matches(matcher: &RegexMatcher, text: &str) -> bool {
    matcher.is_match(text.as_bytes()).expect("fixed pattern")
}

fn count_matches(matcher: &RegexMatcher, text: &str) -> usize {
    let mut count = 0;
    matcher
        .find_iter(text.as_bytes(), |_| {
            count += 1;
            true
        })
        .expect("fixed pattern");
    count
}

/// Join wrapped lines and preserve headings, lists and paragraph breaks.
pub fn page_to_markdown(text: &str) -> String {
    let without_cr = replace_matches(&CR, text, |_| String::new());
    let joined = replace_matches(&HYPHEN, &without_cr, |found| found.replace("-\n", ""));
    let lines: Vec<_> = joined.split('\n').map(js::trim).collect();
    lines
        .split(|line| line.is_empty())
        .filter(|block| !block.is_empty())
        .map(|block| {
            if let [one] = block {
                if js::len(one) <= 70
                    && !matches(&PUNCTUATION, one)
                    && count_matches(&SPACES, one) < 10
                    && !matches(&HEADING_LIST, one)
                {
                    return format!("## {one}");
                }
            }
            let separator = if block.iter().all(|line| matches(&LIST, line)) {
                "\n"
            } else {
                " "
            };
            block.join(separator)
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// Plan text and picture reads for extracted pages in document order.
pub fn plan_pdf(data: &[u8], pages: &[impl AsRef<str>]) -> PdfPlan {
    let mut plan = PdfPlan {
        file_id: file_id_of(data),
        pages: Vec::with_capacity(pages.len()),
        image_pages: Vec::new(),
        skipped: 0,
        markdown: String::new(),
    };
    let mut text_pages = Vec::new();
    for (index, page) in pages.iter().enumerate() {
        let text = page.as_ref();
        let n = index + 1;
        let kind = classify_page(text);
        plan.pages.push(PagePlan {
            n,
            chars: js::len(js::trim(text)),
            kind,
        });
        if kind == PageKind::Text {
            text_pages.push(format!("— {n} —\n{}", page_to_markdown(text)));
        } else if plan.image_pages.len() < MAX_IMAGE_PAGES {
            plan.image_pages.push(n);
        } else {
            plan.skipped += 1;
        }
    }
    plan.markdown = text_pages.join("\n\n");
    plan
}

fn add_marked_page<'a>(pages: &mut HashMap<usize, &'a str>, part: &'a str) {
    if let Some(mark) = MARK.find(part.as_bytes()).expect("fixed page mark pattern") {
        let digits = &part["— ".len()..mark.end() - " —\n".len()];
        if let Ok(n) = digits.parse() {
            pages.insert(n, part);
        }
    }
}

/// Merge extracted and image text in page order, retaining the image-cap note.
pub fn merge_plan(plan: &PdfPlan, read: &HashMap<usize, String>) -> String {
    let markdown = &plan.markdown;
    let mut text_pages = HashMap::new();
    let mut start = 0;
    NEWLINE
        .find_iter(markdown.as_bytes(), |newline| {
            if markdown[newline.end()..]
                .strip_prefix('\n')
                .is_some_and(|suffix| matches(&MARK, suffix))
            {
                add_marked_page(&mut text_pages, &markdown[start..newline.start()]);
                start = newline.end() + 1;
            }
            true
        })
        .expect("fixed page boundary pattern");
    add_marked_page(&mut text_pages, &markdown[start..]);

    let mut out = Vec::new();
    for page in &plan.pages {
        let n = page.n;
        if let Some(text) = text_pages.get(&n) {
            out.push((*text).to_owned());
        } else if let Some(text) = read
            .get(&n)
            .map(|text| js::trim(text))
            .filter(|text| !text.is_empty())
        {
            out.push(format!("— {n} —\n{text}"));
        }
    }
    let mut merged = out.join("\n\n");
    if plan.skipped != 0 {
        merged.push_str(&format!(
            "\n\n({} pages that need a picture were not read.)",
            plan.skipped
        ));
    }
    merged
}
