//! What others are shown of the owner's text: shares.ts `cleanForShare` and `snapshotOf`, guests.ts `publicError`.

use std::sync::OnceLock;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js;

use crate::json::Value;

/// What a guest or someone not signed in is told instead of an error that is not for them.
pub const GUEST_ERROR: &str = "Something went wrong on the owner's computer.";

/// JavaScript's `\s`, as the inside of a class.
const SPACE: &str = r"\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}";

struct Patterns {
    windows_home: RegexMatcher,
    unix_home: RegexMatcher,
    short_key: RegexMatcher,
    long_key: RegexMatcher,
    device_key: RegexMatcher,
    named: RegexMatcher,
    address: RegexMatcher,
    query: RegexMatcher,
    local_path: RegexMatcher,
    attached: RegexMatcher,
    blank_lines: RegexMatcher,
}

fn patterns() -> &'static Patterns {
    static ALL: OnceLock<Patterns> = OnceLock::new();
    ALL.get_or_init(|| {
        let p = |source: &str| js::pattern(&source.replace("{J}", SPACE), false);
        Patterns {
            windows_home: p(r#"{B}[A-Za-z]:[\\/](?i-u:users)[\\/][^\\/{J}"'`)\]]+"#),
            unix_home: p(r#"(^|[{J}"'`(])/(?:home|Users)/[^/{J}"'`)\]]+"#),
            short_key: p(r"{B}(sk|pk|rk)-[A-Za-z0-9_-]{8,}"),
            long_key: p(r"{B}(ghp|gho|ghu|ghs|github_pat|hf|xox[abp])_[A-Za-z0-9_]{8,}"),
            device_key: p(r"{B}kd_[A-Za-z0-9_-]{8,}"),
            named: p(r#"{B}((?i-u:bearer|token|apikey|api_key|password|secret))([=: ]+)[^{J}&"']{4,}"#),
            address: p(r"(https?://)[^{J}/:@]+:[^{J}/@]+@"),
            query: p(r#"([?&](?i-u:token|key|sig|signature)=)[^{J}&"']+"#),
            local_path: p(r#"[A-Za-z]:[\\/]|\\\\|(^|[{J}'"`(=])~?/[^{J}/]"#),
            attached: p(r"\[(?:Attached|קובץ מצורף|מצורף)[{J}]*:[{J}]*([^\]\n]+)\]"),
            blank_lines: p(r"\n{3,}"),
        }
    })
}

/// The text of one group of a match.
type Group<'a> = dyn Fn(usize) -> String + 'a;

/// `text.replace(/…/g, …)`: `into` gets the groups and writes what replaces the match.
fn replace(matcher: &RegexMatcher, text: &str, into: &dyn Fn(&Group<'_>, &mut String)) -> String {
    let (mut out, mut done) = (String::new(), 0);
    // A search that fails shows nothing rather than what was not cleaned.
    let Ok(mut found) = matcher.new_captures() else { return String::new() };
    let searched = matcher.captures_iter(text.as_bytes(), &mut found, |caps| {
        let Some(all) = caps.get(0) else { return true };
        out.push_str(&text[done..all.start()]);
        into(&|i| caps.get(i).map_or_else(String::new, |m| text[m].to_string()), &mut out);
        done = all.end();
        true
    });
    if searched.is_err() {
        return String::new();
    }
    out.push_str(&text[done..]);
    out
}

/// Hides local paths and things that look like keys, tokens or passwords.
pub fn clean_for_share(text: &str, home: &str) -> String {
    let p = patterns();
    let mut t = text.to_string();
    if js::len(home) > 3 {
        t = t.replace(home, "~").replace(&home.replace('\\', "/"), "~");
    }
    let t = replace(&p.windows_home, &t, &|_, out| out.push('~'));
    let t = replace(&p.unix_home, &t, &|g, out| out.push_str(&format!("{}~", g(1))));
    let t = replace(&p.short_key, &t, &|g, out| out.push_str(&format!("{}-…", g(1))));
    let t = replace(&p.long_key, &t, &|g, out| out.push_str(&format!("{}_…", g(1))));
    let t = replace(&p.device_key, &t, &|_, out| out.push_str("kd_…"));
    let t = replace(&p.named, &t, &|g, out| out.push_str(&format!("{}{}…", g(1), g(2))));
    let t = replace(&p.address, &t, &|g, out| out.push_str(&format!("{}…@", g(1))));
    replace(&p.query, &t, &|g, out| out.push_str(&format!("{}…", g(1))))
}

/// An error message safe for a guest: the generic one when it names a folder, else cleaned.
pub fn public_error(message: &str, home: &str) -> String {
    if patterns().local_path.is_match(message.as_bytes()).unwrap_or(true) {
        GUEST_ERROR.to_string()
    } else {
        clean_for_share(message, home)
    }
}

/// The messages of a share, from (type, text) of the chat's events.
pub fn snapshot_of<'a>(events: impl Iterator<Item = (&'a str, &'a str)>, home: &str) -> Vec<Value> {
    let p = patterns();
    let mut out = Vec::new();
    for (kind, text) in events.filter(|(kind, _)| matches!(*kind, "user" | "assistant")) {
        let mut files = Vec::new();
        if let Ok(mut found) = p.attached.new_captures() {
            let _ = p.attached.captures_iter(text.as_bytes(), &mut found, |caps| {
                let path = caps.get(1).map_or("", |m| &text[m]);
                let name = js::trim(path).rsplit(['/', '\\']).next().unwrap_or("");
                if !name.is_empty() {
                    files.push(Value::text(clean_for_share(name, home)));
                }
                true
            });
        }
        let shown = replace(&p.attached, text, &|_, _| {});
        let shown = replace(&p.blank_lines, &shown, &|_, o| o.push_str("\n\n"));
        let shown = clean_for_share(js::trim(&shown), home);
        if shown.is_empty() && files.is_empty() {
            continue;
        }
        let mut message = vec![("role".to_string(), Value::text(kind)), ("text".to_string(), Value::text(js::head(&shown, 100_000)))];
        if !files.is_empty() {
            message.push(("files".to_string(), Value::Arr(files)));
        }
        out.push(Value::Obj(message));
    }
    out.split_off(out.len().saturating_sub(500))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_and_local_paths_are_hidden() {
        let home = "/srv/h/someone";
        let cases = [
            ("see /srv/h/someone/a.txt", "see ~/a.txt"),
            ("in C:\\Users\\nobody\\x and /home/nobody/y", "in ~\\x and ~/y"),
            ("sk-abcdefgh12 ghp_abcdefgh kd_abcdefgh", "sk-… ghp_… kd_…"),
            ("Bearer abcd1234 password=hunter22", "Bearer … password=…"),
            ("https://u:pw@host/x?a=1&Token=zzz", "https://…@host/x?a=1&Token=…"),
        ];
        for (from, to) in cases {
            assert_eq!(clean_for_share(from, home), to, "{from}");
        }
        assert_eq!(public_error("no such file /etc/x", home), GUEST_ERROR);
        assert_eq!(public_error("D:\\work is gone", home), GUEST_ERROR);
        assert_eq!(public_error("The model is busy.", home), "The model is busy.");
    }

    #[test]
    fn a_snapshot_keeps_the_words_and_the_files_names() {
        let events = [("user", "[Attached: /x/y/plan.pdf]\n\n\n\nread it"), ("tool_call", "secret"), ("assistant", "  ")];
        let got = Value::Arr(snapshot_of(events.into_iter(), "")).write();
        assert_eq!(got, r#"[{"role":"user","text":"read it","files":["plan.pdf"]}]"#);
    }
}
