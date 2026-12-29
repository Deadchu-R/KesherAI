//! A live quiz with classmates (`packages/core/src/live-quiz.ts`), a library nothing calls yet: rooms in memory for
//! three hours at most, joining, answering against the clock, the scoreboard, the two views and the friends' page.
//!
//! The clock is given by the caller (milliseconds) and the random tokens come through [`Random`].

use std::collections::HashMap;

use grep_matcher::Matcher;

use crate::hub::{self, to_b64url};
use crate::json::Value;
use kesher_base::js::{pattern, trim};

const MAX_ROOMS: usize = 5;
const MAX_PLAYERS: usize = 60;
const LIFE: f64 = 3.0 * 60.0 * 60_000.0;
/// The seconds to answer when the host gives none.
pub const DEFAULT_SECONDS: f64 = 20.0;

/// The source of a room's token and a player's id.
pub trait Random {
    /// Sixteen random bytes.
    ///
    /// # Errors
    /// There is no randomness.
    fn sixteen(&mut self) -> Result<[u8; 16], String>;
}

/// The system's secure random source.
pub struct SystemRandom;

impl Random for SystemRandom {
    fn sixteen(&mut self) -> Result<[u8; 16], String> {
        hub::random()
    }
}

/// A refusal, with the HTTP status the TypeScript puts on its error.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    pub status: u16,
    pub message: String,
}

fn refused(status: u16, message: &str) -> Refused {
    Refused { status, message: message.to_string() }
}

fn token_from(random: &mut dyn Random) -> Result<String, Refused> {
    random.sixteen().map(|bytes| to_b64url(&bytes)).map_err(|message| Refused { status: 500, message })
}

/// One question of the course's quiz (`StudyQuestion`, the parts a live quiz reads).
#[derive(Debug, Clone, PartialEq)]
pub struct Question {
    pub q: String,
    pub options: Vec<String>,
    /// The right option; -1 for an open or case question.
    pub answer: f64,
    pub explain: String,
}

/// A room's stage.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    Lobby,
    Question,
    Reveal,
    End,
}

impl Stage {
    /// The stage's name.
    pub fn as_str(self) -> &'static str {
        match self {
            Stage::Lobby => "lobby",
            Stage::Question => "question",
            Stage::Reveal => "reveal",
            Stage::End => "end",
        }
    }
}

#[derive(Debug, Clone)]
struct Player {
    name: String,
    score: f64,
    /// By question: the choice, and when it came (ms after the question opened).
    answers: HashMap<usize, (f64, f64)>,
}

/// A room.
#[derive(Debug, Clone)]
pub struct Room {
    pub token: String,
    pub title: String,
    pub questions: Vec<Question>,
    pub stage: Stage,
    /// The question showing (or just shown).
    pub qi: usize,
    /// When the question opened (ms).
    pub opened_at: f64,
    /// Seconds to answer.
    pub seconds: f64,
    /// Ids and players, in the order they joined.
    players: Vec<(String, Player)>,
    pub created_at: f64,
}

/// `s.slice(0, n)`; half a surrogate pair at the cut becomes U+FFFD (what a browser shows for it).
fn slice(s: &str, n: usize) -> String {
    String::from_utf16_lossy(&s.encode_utf16().take(n).collect::<Vec<_>>())
}

/// `Math.round`.
fn round(x: f64) -> f64 {
    let low = x.floor();
    if x - low >= 0.5 {
        low + 1.0
    } else {
        low
    }
}

/// `Math.max` (`f64::max` drops a NaN, JavaScript keeps it).
fn max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

/// `Math.min`.
fn min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

/// The rooms, oldest first (the TypeScript's module-wide map).
#[derive(Debug, Default)]
pub struct Rooms {
    rooms: Vec<Room>,
}

impl Rooms {
    pub fn new() -> Rooms {
        Rooms::default()
    }

    fn clean(&mut self, now: f64) {
        self.rooms.retain(|r| {
            let age = now - r.created_at;
            age <= LIFE || age.is_nan()
        });
    }

    /// `createRoom`: a new room for these questions (multiple choice only).
    ///
    /// # Errors
    /// No multiple-choice question (400), or no randomness.
    pub fn create_room(&mut self, title: &str, questions: &[Question], seconds: f64, now: f64, random: &mut dyn Random) -> Result<&mut Room, Refused> {
        self.clean(now);
        let questions: Vec<Question> = questions.iter().filter(|q| q.options.len() >= 2 && q.answer >= 0.0).take(40).cloned().collect();
        if questions.is_empty() {
            return Err(refused(400, "No multiple-choice questions for a live quiz."));
        }
        while self.rooms.len() >= MAX_ROOMS {
            self.rooms.remove(0);
        }
        let room = Room {
            token: token_from(random)?,
            title: slice(title, 120),
            questions,
            stage: Stage::Lobby,
            qi: 0,
            opened_at: 0.0,
            seconds: max(5.0, min(120.0, round(seconds))),
            players: Vec::new(),
            created_at: now,
        };
        let at = self.rooms.len();
        self.rooms.push(room);
        Ok(&mut self.rooms[at])
    }

    /// `getRoom`: a room, or `None` (gone or expired).
    pub fn get_room(&mut self, token: &str, now: f64) -> Option<&mut Room> {
        self.clean(now);
        // `\w` without the u flag is ASCII.
        if !pattern("^[0-9A-Za-z_-]{8,40}$", false).is_match(token.as_bytes()).unwrap_or(false) {
            return None;
        }
        self.rooms.iter_mut().find(|r| r.token == token)
    }

    /// `closeRoom`.
    pub fn close_room(&mut self, token: &str) {
        self.rooms.retain(|r| r.token != token);
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

impl Room {
    fn player(&self, pid: &str) -> Option<&Player> {
        self.players.iter().find(|(id, _)| id == pid).map(|(_, p)| p)
    }

    /// `advance`: lobby, first question, its answer, next question, and so on to the end.
    pub fn advance(&mut self, now: f64) {
        match self.stage {
            Stage::Lobby => (self.stage, self.qi, self.opened_at) = (Stage::Question, 0, now),
            Stage::Question => self.stage = Stage::Reveal,
            Stage::Reveal if self.qi + 1 >= self.questions.len() => self.stage = Stage::End,
            Stage::Reveal => (self.stage, self.qi, self.opened_at) = (Stage::Question, self.qi + 1, now),
            Stage::End => {}
        }
    }

    /// `join`: a friend joins with a name (trimmed, at most 24 letters); returns her player id.
    ///
    /// # Errors
    /// No name (400), a full room (409), or no randomness.
    pub fn join(&mut self, name: &str, random: &mut dyn Random) -> Result<String, Refused> {
        let kept: String = name.chars().filter(|&c| c >= ' ' && c != '<' && c != '>').collect();
        let name = slice(trim(&kept), 24);
        if name.is_empty() {
            return Err(refused(400, "Type a name."));
        }
        if self.players.len() >= MAX_PLAYERS {
            return Err(refused(409, "The room is full."));
        }
        let pid = token_from(random)?;
        self.players.push((pid.clone(), Player { name, score: 0.0, answers: HashMap::new() }));
        Ok(pid)
    }

    /// `answer`: once per question, in time; a right one scores 500 to 1000 (faster is more). `qi` and `choice` are
    /// JavaScript numbers as the request gave them. Returns whether it counted.
    pub fn answer(&mut self, pid: &str, qi: f64, choice: f64, now: f64) -> bool {
        if self.stage != Stage::Question || qi != self.qi as f64 {
            return false;
        }
        let (at, opened, seconds) = (self.qi, self.opened_at, self.seconds);
        let Some(q) = self.questions.get(at) else { return false };
        let Some((_, p)) = self.players.iter_mut().find(|(id, _)| id == pid) else { return false };
        if p.answers.contains_key(&at) || choice.fract() != 0.0 || !choice.is_finite() || choice < 0.0 || choice >= q.options.len() as f64 {
            return false;
        }
        let ms = now - opened;
        if ms > seconds * 1000.0 + 1500.0 {
            return false;
        }
        p.answers.insert(at, (choice, ms));
        if choice == q.answer {
            p.score += round(1000.0 - 500.0 * min(1.0, ms / (seconds * 1000.0)));
        }
        true
    }

    fn best(&self, at_most: usize) -> Value {
        let mut players: Vec<&Player> = self.players.iter().map(|(_, p)| p).collect();
        players.sort_by(|a, b| b.score.total_cmp(&a.score));
        Value::Arr(players.into_iter().take(at_most).map(|p| object(vec![("name", Value::text(&p.name)), ("score", Value::number(p.score))])).collect())
    }

    /// `board`: the scoreboard, best first, as `[{name, score}]`.
    pub fn board(&self) -> Value {
        self.best(usize::MAX)
    }

    fn view(&self, pid: Option<&str>, now: f64) -> Vec<(&'static str, Value)> {
        let q = self.questions.get(self.qi);
        let p = pid.filter(|pid| !pid.is_empty()).and_then(|pid| self.player(pid));
        let shown = matches!(self.stage, Stage::Question | Stage::Reveal);
        let mut out = vec![
            ("title", Value::text(&self.title)),
            ("stage", Value::text(self.stage.as_str())),
            ("qi", Value::number(self.qi as f64)),
            ("count", Value::number(self.questions.len() as f64)),
        ];
        if let Some(q) = q.filter(|_| shown) {
            out.push(("q", Value::text(&q.q)));
            out.push(("options", Value::Arr(q.options.iter().map(Value::text).collect())));
        }
        if self.stage == Stage::Question {
            out.push(("left", Value::number(max(0.0, (self.seconds - (now - self.opened_at) / 1000.0).ceil()))));
        }
        if let Some(q) = q.filter(|_| self.stage == Stage::Reveal) {
            out.push(("answer", Value::number(q.answer)));
            out.push(("explain", Value::text(&q.explain)));
        }
        if let Some(p) = p {
            let mut me = vec![("name", Value::text(&p.name)), ("score", Value::number(p.score))];
            if let Some(&(choice, _)) = p.answers.get(&self.qi) {
                me.push(("picked", Value::number(choice)));
            }
            out.push(("me", object(me)));
        }
        if matches!(self.stage, Stage::Reveal | Stage::End) {
            out.push(("board", self.best(10)));
        }
        out.push(("players", Value::number(self.players.len() as f64)));
        out
    }

    /// `playerView`: what a player's phone sees.
    pub fn player_view(&self, pid: Option<&str>, now: f64) -> Value {
        object(self.view(pid, now))
    }

    /// `hostView`: as a player sees, plus how many answered and every name.
    pub fn host_view(&self, now: f64) -> Value {
        let mut out = self.view(None, now);
        let answered = self.players.iter().filter(|(_, p)| p.answers.contains_key(&self.qi)).count();
        out.push(("answered", Value::number(answered as f64)));
        out.push(("names", Value::Arr(self.players.iter().map(|(_, p)| Value::text(&p.name)).collect())));
        // Spreading keeps `board` where the player view had it.
        match out.iter_mut().find(|(k, _)| *k == "board") {
            Some(member) => member.1 = self.best(20),
            None => out.push(("board", self.best(20))),
        }
        object(out)
    }
}

/// `livePage`: the page friends open (no app, no account): small, its own script only.
pub fn live_page(token: &str, nonce: &str) -> String {
    [PAGE_HEAD, nonce, PAGE_SCRIPT, &Value::text(token).write(), PAGE_REST].concat()
}

const PAGE_HEAD: &str = r##"<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>בוחן חי · KesherAI</title>
<style>body{margin:0;font:17px system-ui,Arial,sans-serif;background:#121213;color:#eee;display:flex;justify-content:center}main{width:min(560px,100%);padding:16px;box-sizing:border-box;display:flex;flex-direction:column;gap:12px}h1{font-size:20px;margin:0}p{margin:0}button,input{font:inherit;border-radius:12px;border:1px solid #333;padding:12px;background:#1e1f24;color:inherit}button{cursor:pointer}.opt{text-align:start;width:100%}.opt.right{border-color:#2e9e6a;background:#2e9e6a33}.opt.wrong{border-color:#c0392b;background:#c0392b33}.opt.mine{outline:2px solid #a5b4ff}.muted{color:#9a9caa;font-size:14px}.big{font-size:44px;font-weight:800}.row{display:flex;gap:8px;align-items:center}ol{margin:0;padding-inline-start:20px;line-height:1.8}.primary{background:#a5b4ff;color:#111;border:0;font-weight:700}</style></head>
<body><main id="m"><p class="muted">…</p></main>
<script nonce=""##;
const PAGE_SCRIPT: &str = r##"">
const T="##;
const PAGE_REST: &str = r##";const m=document.getElementById("m");let pid=sessionStorage.getItem("lq-"+T)||"";let last="";
const esc=(s)=>String(s).replace(/[&<>"]/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
async function tick(){let s;try{s=await (await fetch("/q/"+T+"/state"+(pid?"?pid="+pid:""))).json();}catch{return;}
if(s.error){m.innerHTML='<h1>הבוחן הסתיים או לא קיים</h1>';return;}
const key=JSON.stringify([s.stage,s.qi,s.left,s.me&&s.me.picked,s.players,!pid]);if(key===last)return;last=key;
let h='<h1>'+esc(s.title)+'</h1>';
if(!pid){h+='<p class="muted">'+s.players+' משתתפים</p><input id="n" maxlength="24" placeholder="השם שלך" dir="auto"><button class="primary" id="j">להצטרף</button>';m.innerHTML=h;document.getElementById("j").onclick=async()=>{const n=document.getElementById("n").value.trim();if(!n)return;const r=await (await fetch("/q/"+T+"/join",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:n})})).json();if(r.pid){pid=r.pid;sessionStorage.setItem("lq-"+T,pid);last="";tick();}else alert(r.error||"");};return;}
h+='<p class="muted">'+esc(s.me?s.me.name:"")+' · '+(s.me?s.me.score:0)+' נקודות</p>';
if(s.stage==="lobby")h+='<p>מחכים שהבוחן יתחיל… ('+s.players+' משתתפים)</p>';
if(s.stage==="question"||s.stage==="reveal"){h+='<p class="muted">שאלה '+(s.qi+1)+' מתוך '+s.count+(s.stage==="question"?' · <b>'+s.left+'</b> שניות':'')+'</p><b dir="auto">'+esc(s.q)+'</b>';
s.options.forEach((o,i)=>{let c="opt";if(s.stage==="reveal"){if(i===s.answer)c+=" right";else if(s.me&&s.me.picked===i)c+=" wrong";}if(s.me&&s.me.picked===i)c+=" mine";h+='<button class="'+c+'" data-i="'+i+'" dir="auto" '+((s.stage!=="question"||(s.me&&s.me.picked!==undefined)||!s.left)?"disabled":"")+'>'+esc(o)+'</button>';});
if(s.stage==="reveal"&&s.explain)h+='<p class="muted" dir="auto">'+esc(s.explain)+'</p>';}
if(s.board&&s.board.length)h+='<b>'+(s.stage==="end"?'התוצאה הסופית':'הטבלה')+'</b><ol>'+s.board.map((b)=>'<li dir="auto">'+esc(b.name)+' · '+b.score+'</li>').join("")+'</ol>';
m.innerHTML=h;m.querySelectorAll("button[data-i]").forEach((b)=>b.onclick=async()=>{await fetch("/q/"+T+"/answer",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({pid,qi:s.qi,choice:Number(b.dataset.i)})});last="";tick();});}
tick();setInterval(tick,1000);
</script></body></html>"##;
