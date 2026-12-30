//! The PC's side of the lead chat, ported from `packages/core/src/lead-chat.ts` (library only, nothing calls it yet).
//! Asks and answers are JSON values. The task chat's desk, the context inputs, the Claude usage and the model are the
//! caller's ([`LeadChatHost`]). One desk takes one ask at a time (`&mut self`), so there is no "busy" answer here: a
//! host that shares the model refuses in [`LeadChatHost::complete`].

use crate::json::Value;
use crate::lead_route::*;
use crate::resume_board::set;
use kesher_base::js::{head, trim};

/// How long a built context pack is reused.
pub const PACK_TTL_MS: f64 = 20_000.0;
/// A model answer that takes longer falls back to the pack: the host stops it and answers with an error.
pub const ASK_MODEL_MS: u64 = 30_000;
/// The model's answer limits.
pub const ASK_MAX_TOKENS: u32 = 260;
pub const ASK_TEMPERATURE: f64 = 0.2;

const ASK_SYSTEM: &str = "You are the project lead's assistant for KesherAI. Answer ONLY from the context below, in at most 5 short sentences, in the language of the question (Hebrew or English). If the context does not say, answer that you do not know and suggest adding a task. Never invent numbers or task names.";

/// What the desk reads and calls.
pub trait LeadChatHost {
    /// The task chat's desk: every message that is not the lead's own, and Apply, Cancel, Undo and the log.
    fn handle_task(&mut self, ask: &Value) -> Value;
    /// The task chat's proposal of these actions (nothing changes before an apply).
    fn propose_actions(&mut self, ask: &Value, text: &str, actions: &[Value]) -> Value;
    /// The inputs of the context pack.
    fn gather(&mut self) -> Result<Value, String>;
    /// The last Claude Code usage; `None` when unknown.
    fn claude_quota(&mut self) -> Option<Value>;
    /// Whether a chat model can answer now.
    fn has_model(&self) -> bool;
    /// A completion on the CPU pool's `chat` role; `on_text` gets the reply so far.
    fn complete(&mut self, messages: &[Value], on_text: &mut dyn FnMut(&str)) -> Result<String, String>;
    /// Puts a request in the "for Claude" queue; `false` when there is none.
    fn for_claude(&mut self, kind: &str, text: &str) -> bool;
    /// One line to the app's log (never any text of the chat).
    fn log(&mut self, line: &str);
    /// Whether the text may hold a key or token. A check that could not run counts as yes.
    fn has_leak(&self, text: &str) -> bool {
        !crate::leak_guard::find_leaks(text, &crate::leak_guard::Context::default()).is_ok_and(|hits| hits.is_empty())
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn tasks_of(input: &Value) -> &[Value] {
    match input.get("tasks") {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

/// An answer with the routing note.
fn tagged(mut answer: Value, route: &str, worker: &str, link: &str) -> Value {
    let mut lead = vec![("route", Value::text(route)), ("worker", Value::text(worker))];
    if !link.is_empty() {
        lead.push(("link", Value::text(link)));
    }
    set(&mut answer, "lead", object(lead));
    answer
}

/// A plain reply (no changes) with the routing note.
fn reply(ask: &Value, route: &str, text: &str, worker: &str, link: &str) -> Value {
    let mut members: Vec<(&str, Value)> = ask.get("chatId").map(|id| ("chatId", id.clone())).into_iter().collect();
    members.push(("kind", Value::text("reply")));
    members.push(("text", Value::text(short_title(text, 700))));
    tagged(object(members), route, worker, link)
}

fn with_estimate(mut answer: Value, estimate: Value) -> Value {
    if let Some(mut lead) = answer.get("lead").cloned() {
        set(&mut lead, "estimate", estimate);
        set(&mut answer, "lead", lead);
    }
    answer
}

/// `Missing: … Add it? Confirm.` on a proposal that passed the duplicate check.
fn missing(mut answer: Value, he: bool) -> Value {
    if answer.get("proposal").is_some() {
        let mut text = format!("{}: {}", if he { "חסר" } else { "Missing" }, str_of(&answer, "text"));
        let bare = text.strip_suffix('.').unwrap_or(&text);
        if let Some(rest) = bare.strip_suffix(" אשרו").or_else(|| bare.strip_suffix(" Confirm")) {
            text = format!("{rest}{}", if he { " להוסיף? אשרו." } else { " Add it? Confirm." });
        }
        set(&mut answer, "text", Value::text(text));
    }
    answer
}

fn context_worker(he: bool) -> &'static str {
    if he { "הקשר הפרויקט" } else { "Project context" }
}

/// The lead chat's desk on one PC.
#[derive(Default)]
pub struct LeadChat {
    pack: Option<(f64, LeadContext, Value)>,
}

impl LeadChat {
    /// The context pack, reused for [`PACK_TTL_MS`] unless `force`.
    pub fn context(&mut self, force: bool, now: f64, host: &mut impl LeadChatHost) -> LeadContext {
        if let Some((at, ctx, _)) = &self.pack {
            if !force && now - at < PACK_TTL_MS {
                return ctx.clone();
            }
        }
        let input = host.gather().unwrap_or_else(|_| object(vec![("tasks", Value::Arr(Vec::new()))]));
        let ctx = build_lead_context(&input);
        self.pack = Some((now, ctx.clone(), input));
        ctx
    }

    fn have(&self) -> Value {
        self.pack.as_ref().map_or_else(|| object(Vec::new()), |p| p.2.clone())
    }

    /// One ask from the owner's page. Only a message (`say`) is routed; the rest goes to the task chat unchanged.
    /// `on_partial` gets a model reply so far.
    pub fn handle(&mut self, ask: &Value, now: f64, on_partial: &mut dyn FnMut(&str), host: &mut impl LeadChatHost) -> Value {
        if str_of(ask, "op") != "say" {
            return host.handle_task(ask);
        }
        let text = trim(str_of(ask, "text"));
        let he = has_hebrew_letters(text);
        let route = classify_lead(text);
        host.log(&format!("Lead chat: {route}"));
        let to_claude = re!(r"^(?:שאל את קלוד|תשאל את קלוד|ask claude|for claude){S}*[:,-]?{S}*((?s:.{3,}))$", i);
        let for_claude = groups(to_claude, text);
        // Whatever the route, a text on its way to Claude is checked too.
        if (for_claude.is_some() || !["tasks", "status", "next"].contains(&route)) && host.has_leak(text) {
            let refusal = if he { "ההודעה נראית כמו מפתח או טוקן, אז לא העברתי אותה לאף סוכן. הסירו אותו ונסו שוב." } else { "The message looks like it holds a key or a token, so I did not pass it to any agent. Remove it and try again." };
            return reply(ask, route, refusal, if he { "אין" } else { "None" }, "");
        }
        if let Some(groups) = for_claude {
            if host.for_claude("question", groups[1]) {
                let sent = if he { "נשלח לקלוד. התשובה תופיע כאן." } else { "Sent to Claude. The answer will show here." };
                return reply(ask, route, sent, "Claude", "#/lead");
            }
        }
        // Check before add: a new request is looked up first.
        if ["research", "design", "code"].contains(&route) {
            self.context(false, now, host);
            if let Some(dup) = find_existing(text, &self.have()) {
                return reply(ask, route, &existing_text(&dup, he), context_worker(he), "#/task-inbox");
            }
        }
        match route {
            "companion" => self.companion(ask, text, he, host),
            "research" => missing(self.research(ask, text, he, host), he),
            "design" => missing(self.design(ask, text, he, host), he),
            "code" => missing(self.code(ask, text, he, now, host), he),
            "status" => {
                let status = self.status_text(he, now, host);
                reply(ask, route, &status, context_worker(he), "")
            }
            "next" => {
                let next = self.next_text(he, found(re!(r"קטגור|categor", i), text), now, host);
                reply(ask, route, &next, context_worker(he), "")
            }
            "ask" => self.ask(ask, text, he, now, on_partial, host),
            _ => {
                let answer = host.handle_task(ask);
                tagged(answer, "tasks", if he { "צ'אט משימות" } else { "Task chat" }, "#/task-inbox")
            }
        }
    }

    /// The size and priority guess, from what was read for the duplicate check.
    fn estimate(&self, text: &str, kind: &str) -> Value {
        let have = self.have();
        lead_estimate(text, kind, tasks_of(&have), str_of(&have, "workList"))
    }

    /// Adds a task or research at once through the task chat's own apply, so Undo takes it back.
    #[allow(clippy::too_many_arguments)]
    fn add_now(&self, ask: &Value, route: &str, text: &str, action: Value, worker: &str, link: &str, he: bool, estimate: Value, host: &mut impl LeadChatHost) -> Value {
        let proposed = host.propose_actions(ask, text, &[action]);
        let Some(id) = proposed.get("proposal").and_then(|p| p.get("id")).filter(|id| crate::lead_inbox::truthy(Some(id))).cloned() else {
            return tagged(proposed, route, worker, link);
        };
        let mut apply = ask.clone();
        set(&mut apply, "op", Value::text("apply"));
        set(&mut apply, "proposalId", id);
        let mut done = host.handle_task(&apply);
        let ok = str_of(&done, "kind") == "applied" && !crate::lead_inbox::truthy(done.get("failed"));
        let message = if ok {
            format!("{text} {}", if he { "נוסף. אפשר לבטל עם \"Undo last\"." } else { "Added. \"Undo last\" takes it back." })
        } else {
            format!("{text} {}", str_of(&done, "text"))
        };
        set(&mut done, "text", Value::text(short_title(&message, 700)));
        with_estimate(tagged(done, route, worker, link), estimate)
    }

    fn companion(&self, ask: &Value, text: &str, he: bool, host: &mut impl LeadChatHost) -> Value {
        let Some(command) = companion_command_of(text) else {
            let unknown = if he { "לא הבנתי מה לעשות ב-KesherAI. אפשר: פתח, עדכן, תקן, הפעל מחדש, סגור." } else { "I did not get what to do with KesherAI. You can say: open, update, repair, restart, stop." };
            return reply(ask, "companion", unknown, "Kesher Companion", "#/companion");
        };
        let title = if he {
            let verb = match command {
                "open" => "לפתוח",
                "update" => "לעדכן",
                "repair" => "לתקן",
                "restart" => "להפעיל מחדש",
                _ => "לסגור",
            };
            format!("{verb} את KesherAI")
        } else {
            format!("{command} KesherAI")
        };
        let words = if he { "אני מעביר ל-Kesher Companion. אשרו כדי להריץ." } else { "Handing this to Kesher Companion. Confirm to run it." };
        let action = object(vec![("op", Value::text("companion")), ("title", Value::text(title)), ("command", Value::text(command))]);
        tagged(host.propose_actions(ask, words, &[action]), "companion", "Kesher Companion", "#/companion")
    }

    fn research(&self, ask: &Value, text: &str, he: bool, host: &mut impl LeadChatHost) -> Value {
        let lead = re!(r"^(?:תחקור|חקור|מחקר|תעשה מחקר|הוסף מחקר|תוסיף מחקר|research|investigate|look into|find out how){S}*(?:על|ב|את|about|on|into)?{S}*", i);
        let topic = Some(trim(without_start(lead, text))).filter(|t| !t.is_empty()).unwrap_or(text);
        let action = object(vec![("op", Value::text("research")), ("title", Value::text(short_title(topic, 100))), ("topic", Value::text(head(topic, 300)))]);
        let words = if he { "הנחיית מחקר בתור של Gemini (מסודר לפי קטגוריות)." } else { "A research prompt in the Gemini queue (ordered by category)." };
        self.add_now(ask, "research", words, action, "Gemini", "#/task-inbox?research", he, self.estimate(text, "research"), host)
    }

    fn design(&self, ask: &Value, text: &str, he: bool, host: &mut impl LeadChatHost) -> Value {
        let title = lead_design_title(text);
        let what = without_start(re!(r"^עיצוב:{S}*"), &title);
        let goal = design_task_goal(&short_title(what, 80), text);
        let action = object(vec![("op", Value::text("add")), ("title", Value::text(title.as_str())), ("goal", Value::text(goal)), ("executor", Value::text("auto")), ("kind", Value::text("design"))]);
        let words = if he { "משימת עיצוב בלשונית העיצובים." } else { "A design task in the Designs tab." };
        let worker = if he { "לשונית העיצובים" } else { "Designs tab" };
        self.add_now(ask, "design", words, action, worker, "#/design", he, self.estimate(text, "design"), host)
    }

    fn code(&mut self, ask: &Value, text: &str, he: bool, now: f64, host: &mut impl LeadChatHost) -> Value {
        let pick = pick_code_executor(text);
        if pick.claude {
            if let Some(used) = claude_guard(host.claude_quota().as_ref(), now) {
                let pct = Value::number((used + 0.5).floor()).write();
                let stop = CLAUDE_WEEK_STOP_PCT;
                let words = if he {
                    format!("Claude Code עצור: {pct}% מהמכסה השבועית נוצלו (העצירה ב-{stop}%). אפשר להעביר את זה למודל אחר או לחכות לאיפוס.")
                } else {
                    format!("Claude Code is stopped: {pct}% of the weekly window is used (it stops at {stop}%). Give it to another executor or wait for the reset.")
                };
                return reply(ask, "code", &words, "Claude Code", "#/task-inbox");
            }
        }
        let slice = slice_for(&self.context(false, now, host), "code");
        let goal = if slice.is_empty() { text.to_string() } else { format!("{text}\n\nProject context (titles and counts only):\n{slice}") };
        let worker = match pick.executor {
            "local" if he => "מודל מקומי",
            "local" => "Local model",
            "claude" => "Claude Code",
            "opencode" => "OpenCode Go",
            _ => "Gemini code",
        };
        let note = match (pick.claude, he) {
            (true, true) => " Claude Code ירוץ רק אחרי לחיצה על הרצה.",
            (true, false) => " Claude Code runs only after you press Run.",
            _ => "",
        };
        let size = pick.size;
        let words = if he { format!("משימת קוד ({size}) ל-{worker}.{note}") } else { format!("A code task ({size}) for {worker}.{note}") };
        let action = object(vec![("op", Value::text("add")), ("title", Value::text(short_title(text, 120))), ("goal", Value::text(goal)), ("size", Value::text(size)), ("executor", Value::text(pick.executor))]);
        self.add_now(ask, "code", &words, action, worker, "#/task-inbox", he, self.estimate(text, "code"), host)
    }

    /// "Where are we": counts and state from the pack, without the model.
    fn status_text(&mut self, he: bool, now: f64, host: &mut impl LeadChatHost) -> String {
        let c = self.context(false, now, host);
        if c.state.is_empty() && c.work.is_empty() {
            return no_context(he, &c.board);
        }
        let label = |he_label: &'static str, en: &'static str| if he { he_label } else { en };
        let line = |name: &str, value: &str| (!value.is_empty()).then(|| format!("{name}: {value}"));
        let state = (!c.state.is_empty()).then(|| format!("{}: \u{2068}{}\u{2069}", label("הערת HANDOFF (כתובה, עלולה להיות ישנה)", "HANDOFF note (written, may be old)"), short_title(&c.state, 200)));
        [Some(format!("{}: {}", label("לוח", "Board"), c.board)), line(label("מכסות", "Quotas"), &c.quotas), line(label("גרסאות", "Releases"), &c.releases), state]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// "What is next": the categories with the most open items, without the model.
    fn next_text(&mut self, he: bool, all: bool, now: f64, host: &mut impl LeadChatHost) -> String {
        let c = self.context(false, now, host);
        let top: Vec<&str> = c.work.split('\n').take(if all { 30 } else { 4 }).collect();
        let top = top.join("\n");
        if top.is_empty() {
            return no_context(he, &c.board);
        }
        let title = if he { "הבא בתור, לפי קטגוריות (✅ בוצע ⬜ נשאר):" } else { "Next in line, by category (✅ done ⬜ open):" };
        let board = if all { format!("\n{}: {}", if he { "לוח" } else { "Board" }, c.board) } else { String::new() };
        format!("{title}\n{top}{board}")
    }

    /// A question about the project: the small model answers from the whole pack; without it the pack is the answer.
    fn ask(&mut self, ask: &Value, text: &str, he: bool, now: f64, on_partial: &mut dyn FnMut(&str), host: &mut impl LeadChatHost) -> Value {
        if host.has_model() {
            let ctx = self.context(false, now, host);
            let message = |role: &str, content: String| object(vec![("role", Value::text(role)), ("content", Value::text(content))]);
            let messages = [message("system", format!("{ASK_SYSTEM}\n\nContext:\n{}", slice_for(&ctx, "ask"))), message("user", head(text, 600).to_string())];
            let strip = |s: &str| s.replace(['`', '*', '#'], "");
            if let Ok(raw) = host.complete(&messages, &mut |so_far| on_partial(&strip(so_far))) {
                let out = replace(re!(r"{S}*\n+{S}*"), &strip(&raw), " ");
                let out = trim(&out);
                if !out.is_empty() {
                    return reply(ask, "ask", out, if he { "מודל קטן על המעבד" } else { "Small model on the CPU" }, "");
                }
            }
        }
        let answer = if found(re!(r"קטגור|categor", i), text) { self.next_text(he, true, now, host) } else { self.status_text(he, now, host) };
        reply(ask, "ask", &answer, context_worker(he), "")
    }
}

fn no_context(he: bool, board: &str) -> String {
    let words = if he { "אין לי עדיין הקשר על הפרויקט במחשב הזה (אין HANDOFF או רשימת עבודה). המצב של הלוח:" } else { "I have no project context on this PC yet (no HANDOFF or work list). The board:" };
    format!("{words} {board}")
}
