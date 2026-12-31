//! The bulk copies of a Gemini batch (MD-26): `buildGeminiBatches` of packages/shared's gemini-batch.ts, with the claim
//! steps, the short prompts of a fetched copy and `isSecurityItem`: change them together. Pure text; library only.

use kesher_base::js;

const TOP_PER_COPY: usize = 12;
const MAX_CHARS: usize = 60_000;
const MIN_CHARS: usize = 2_000;
const DESIGN_ITEM_CHARS: usize = 2_500;
const KINDS: [&str; 4] = ["design", "research", "deep", "code"];
const SHORTENED_MARK: &str = "\n[… shortened for the batch; the full brief stays on the task in KesherAI]";
const GEM_POINTER: &str = "Follow the rules in this Gem's KesherAI instructions (design, code and research rules); they are not repeated here.";
const RULES_PRIVATE: &str = "The rules hold something private; nothing was copied.";
/// The refusal when a finished copy fails the privacy scan.
pub const COPY_PRIVATE: &str = "A copy holds something private; nothing was copied.";

/// One item to build: its kind, id, title and own prompt.
#[derive(Debug, Clone)]
pub struct Item {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub prompt: String,
}

impl Item {
    pub fn key(&self) -> String {
        format!("{}:{}", self.kind, self.id)
    }
}

/// The kinds' rules and endings, from their owners.
pub trait KindTexts {
    fn rules(&self, kind: &str) -> String;
    fn ending(&self, kind: &str, items: &[&Item]) -> String;
}

/// What `buildGeminiBatches` takes besides the items.
pub struct Options<'a> {
    pub max_items: usize,
    pub max_chars: usize,
    pub stamp: &'a str,
    /// The owner set up a Gem with the rules, so copies only point to them.
    pub gem: bool,
}

#[derive(Debug, Clone)]
pub struct Copy {
    pub text: String,
    pub ids: Vec<String>,
    pub copy_id: String,
    /// Bigger than the size budget: one task alone did not fit, and nothing was cut.
    pub over: bool,
}

pub fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

/// `s.trimEnd()`.
fn trim_end(s: &str) -> &str {
    s.trim_end_matches(|c: char| js::trim(c.encode_utf8(&mut [0; 4])).is_empty())
}

/// `shortDesignBrief`: the head is cut at its end, the board block at the end stays whole.
pub fn short_design_brief(prompt: &str) -> String {
    let p = js::trim(prompt);
    if units(p) <= DESIGN_ITEM_CHARS {
        return p.to_owned();
    }
    let cut = p.rfind("\n\nThe current board").max(p.rfind("\n\nNo board exists")).filter(|at| *at > 0);
    let (body, tail) = p.split_at(cut.unwrap_or(p.len()));
    let room = DESIGN_ITEM_CHARS.saturating_sub(units(tail) + units(SHORTENED_MARK)).max(200);
    let head = js::head(body, room);
    // A cut inside a surrogate pair keeps the space before it, as the TypeScript does.
    let split = head.len() < body.len() && units(head) < room;
    let head = if split { head } else { trim_end(head) };
    format!("{head}{SHORTENED_MARK}{tail}")
}

/// `batchClaimSteps`.
fn claim_steps(copy: &str, keys: &[String]) -> String {
    [
        format!("Steps (copy id {copy}; task keys: {}):", keys.join(", ")),
        format!("1. First choose the tasks you can do fully in this chat now: up to {}, fewer if you cannot do them all well.", keys.len()),
        format!("2. Before any answer or design, call the KesherAI connector's kesher_batch_claim with copy \"{copy}\", ids = the chosen keys, and optionally plan = one short line per task. Wait for its answer and do ONLY the ids it accepts; skip the rejected ones (another chat has them)."),
        "3. Do each accepted task and deliver it as its delivery section at the end says.".to_owned(),
        format!("4. When they are delivered, call kesher_batch_done with copy \"{copy}\" and the delivered ids, and wait for its answer."),
        "No KesherAI tools in this chat: write the line \"Taking: <keys>\" first, then do those tasks.".to_owned(),
    ]
    .join("\n")
}

fn plural(n: usize) -> &'static str {
    if n > 1 {
        "s"
    } else {
        ""
    }
}

/// `connectorPrompt`.
pub fn connector_prompt(copy: &str, keys: &[String], parts: usize) -> String {
    let more = if parts > 1 { format!(" and part 1, then parts 2 to {parts}") } else { String::new() };
    [
        format!("KesherAI batch, copy {copy}: {} task{} ({}).", keys.len(), plural(keys.len()), keys.join(", ")),
        format!("1. Call the KesherAI connector's kesher_batch_get with copy \"{copy}\"{more}. Read the whole text: it holds the tasks, their rules and how to deliver them."),
        format!("2. Follow its steps: kesher_batch_claim first (copy \"{copy}\"), do only the accepted tasks, deliver each with its own tool, then kesher_batch_done."),
        "If kesher_batch_get is not available in this chat, say \"No KesherAI connector here\" and stop.".to_owned(),
    ]
    .join("\n")
}

/// `linkPrompt`.
pub fn link_prompt(url: &str, copy: &str, keys: &[String]) -> String {
    [
        format!("KesherAI batch, copy {copy}: {} task{} ({}).", keys.len(), plural(keys.len()), keys.join(", ")),
        format!("1. Open this link and read the whole plain text: {url}"),
        "   It holds the tasks, their rules and how to deliver them.".to_owned(),
        format!("2. Follow its steps: kesher_batch_claim first (copy \"{copy}\"), do only the accepted tasks, deliver each as it says, then kesher_batch_done."),
        "If you cannot open the link, say \"Cannot open the KesherAI link\" and stop.".to_owned(),
    ]
    .join("\n")
}

/// The `SECURITY` words of `isSecurityItem`, matched as that pattern does (ASCII word boundaries, any case).
fn security_text(text: &str) -> bool {
    if ["אבטח", "סיסמ", "הצפנ", "פריצ"].iter().any(|w| text.contains(w)) {
        return true;
    }
    let low = text.to_ascii_lowercase();
    let b = low.as_bytes();
    let word = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let ends = |at: usize| b.get(at).is_none_or(|c| !word(*c));
    (0..b.len()).filter(|i| *i == 0 || !word(b[i - 1])).any(|i| {
        let at = |w: &str| b[i..].starts_with(w.as_bytes());
        let whole = |w: &str| at(w) && ends(i + w.len());
        let plural = |w: &str| whole(w) || (at(w) && b.get(i + w.len()) == Some(&b's') && ends(i + w.len() + 1));
        let joined = |first: &str, second: &str, seps: &[u8], optional: bool, many: bool| {
            at(first) && {
                let next = i + first.len();
                let starts = [b.get(next).filter(|c| seps.contains(c)).map(|_| next + 1), optional.then_some(next)];
                starts.into_iter().flatten().any(|s| {
                    b[s..].starts_with(second.as_bytes()) && {
                        let e = s + second.len();
                        ends(e) || (many && b.get(e) == Some(&b's') && ends(e + 1))
                    }
                })
            }
        };
        let cve = at("cve-") && {
            let digits = b[i + 4..].iter().take_while(|c| c.is_ascii_digit()).count();
            digits > 0 && ends(i + 4 + digits)
        };
        ["vulnerab", "exploit", "pentest", "encrypt", "decrypt"].iter().any(|w| at(w))
            || cve
            || ["secret", "credential", "password", "passkey"].iter().any(|w| plural(w))
            || ["security", "oauth", "xss", "csrf", "malware"].iter().any(|w| whole(w))
            || joined("api", "key", b"- ", true, true)
            || joined("access", "token", b"- ", false, true)
            || ["sql", "command", "prompt"].iter().any(|w| joined(w, "injection", b"- ", false, false))
    })
}

/// `isSecurityItem`: such a task never goes out by a public link.
pub fn is_security_item(item: &Item) -> bool {
    security_text(&item.title) || security_text(&item.prompt)
}

fn copy_text(items: &[&Item], kinds: &dyn KindTexts, index: usize, total: usize, o: &Options) -> String {
    let tags = items.iter().map(|i| format!("KesherAI#{}", i.id)).collect::<Vec<_>>().join(" ");
    let part = if total > 1 { format!(" (copy {index} of {total})") } else { String::new() };
    let present: Vec<&str> = KINDS.into_iter().filter(|k| items.iter().any(|i| i.kind == *k)).collect();
    let mut lines = vec![format!("KesherAI batch {tags}{part}"), String::new()];
    let of = if total > 1 {
        format!("; this is copy {index} of {total} of one batch, the other copies come in this chat: do only the tasks below")
    } else {
        String::new()
    };
    lines.push(format!("{} task{} for KesherAI ({}){of}. Do every task fully and separately: no merging, no shortening, no placeholder results. Each task has its own heading, Title and task_id; send each back as its kind's delivery section at the end says.", items.len(), plural(items.len()), present.join(", ")));
    lines.push(String::new());
    let keys: Vec<String> = items.iter().map(|i| i.key()).collect();
    if !o.stamp.is_empty() {
        lines.extend([claim_steps(&format!("{}-{index}", o.stamp), &keys), String::new()]);
    }
    let mut pointed = false;
    for kind in &present {
        let rules = kinds.rules(kind);
        let rules = js::trim(&rules);
        if rules.is_empty() {
            continue;
        }
        if !o.gem {
            lines.extend([format!("Rules for the {kind} tasks below (given once):"), rules.to_owned(), String::new()]);
        } else if !pointed {
            lines.extend([GEM_POINTER.to_owned(), String::new()]);
            pointed = true;
        }
    }
    let one_line = |title: &str| {
        let clean: String = title
            .chars()
            .filter(|c| !matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}'))
            .collect();
        js::trim(&js::one_space(&clean)).to_owned()
    };
    for (n, i) in items.iter().enumerate() {
        let label = crate::gemini_batch_2::batch_label(&i.title);
        lines.push(format!("{}. ## KesherAI#{} {}: {}", n + 1, i.id, i.kind, js::head(&label, 120)));
        lines.extend([format!("Title: {}", one_line(&i.title)), format!("task_id: {}", i.id)]);
        lines.extend([js::trim(&i.prompt).to_owned(), String::new()]);
    }
    for kind in &present {
        let of_kind: Vec<&Item> = items.iter().copied().filter(|i| i.kind == *kind).collect();
        let ending = kinds.ending(kind, &of_kind);
        let ending = js::trim(&ending);
        if !ending.is_empty() {
            lines.extend([ending.to_owned(), String::new()]);
        }
    }
    trim_end(&lines.join("\n")).to_owned()
}

/// `buildGeminiBatches`: the copies, and the keys held back because their text is private.
pub fn build_batches(
    items: &[Item],
    kinds: &dyn KindTexts,
    o: &Options,
    leaks: &dyn Fn(&str) -> bool,
) -> Result<(Vec<Copy>, Vec<String>), &'static str> {
    if KINDS.iter().any(|k| leaks(&kinds.rules(k))) {
        return Err(RULES_PRIVATE);
    }
    let max_items = o.max_items.clamp(1, TOP_PER_COPY);
    let max_chars = o.max_chars.clamp(MIN_CHARS, MAX_CHARS);
    let mut held = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut usable = Vec::new();
    for item in items {
        let id_ok = (1..=64).contains(&item.id.len())
            && item.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        if !id_ok || !seen.insert(item.key()) {
            continue;
        }
        if leaks(&format!("{}\n{}", item.title, item.prompt)) {
            held.push(item.key());
        } else if item.kind == "design" {
            usable.push(Item { prompt: short_design_brief(&item.prompt), ..item.clone() });
        } else {
            usable.push(item.clone());
        }
    }
    let mut groups: Vec<Vec<&Item>> = Vec::new();
    let mut current: Vec<&Item> = Vec::new();
    for item in &usable {
        current.push(item);
        if current.len() > 1
            && (current.len() > max_items || units(&copy_text(&current, kinds, 99, 99, o)) > max_chars)
        {
            current.pop();
            groups.push(std::mem::replace(&mut current, vec![item]));
        }
    }
    if !current.is_empty() {
        groups.push(current);
    }
    let copies: Vec<Copy> = groups
        .iter()
        .enumerate()
        .map(|(n, group)| {
            let text = copy_text(group, kinds, n + 1, groups.len(), o);
            Copy {
                over: units(&text) > max_chars,
                ids: group.iter().map(|i| i.key()).collect(),
                copy_id: format!("{}-{}", o.stamp, n + 1),
                text,
            }
        })
        .collect();
    if copies.iter().any(|c| leaks(&c.text)) {
        return Err(COPY_PRIVATE);
    }
    Ok((copies, held))
}
