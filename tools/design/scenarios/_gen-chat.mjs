import { writeFileSync } from "node:fs";

const css = `*{box-sizing:border-box}body{margin:0;background:#121213;color:#ededee;font:15px/1.45 Rubik,Heebo,system-ui,sans-serif;overflow-wrap:anywhere}
h1{font-size:20px;margin:0}h2{font-size:16px;margin:0}h3{font-size:13px;margin:8px 4px 0;color:#94949c;font-weight:500}
.app{display:flex;min-height:100vh}.side{width:220px;flex:none;background:#18181a;border-inline-end:1px solid #2a2a2e;padding:20px 12px;display:flex;flex-direction:column;gap:4px}
.side b{padding:8px 12px;font-size:18px}.side span{padding:9px 12px;border-radius:9px;color:#c6c6cb;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.side span.on{background:rgba(152,163,255,.13);color:#ededee}
.main{flex:1;min-width:0;padding:24px;display:flex;flex-direction:column;gap:12px;max-width:960px;margin:0 auto}
.card{background:#18181a;border:1px solid #2a2a2e;border-radius:14px;padding:14px 16px;display:flex;flex-direction:column;gap:8px;min-width:0}
.card.inner{background:#1f1f22}.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}.grow{flex:1;min-width:0}
.m{color:#94949c;font-size:13px}.btn{min-height:44px;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:0 16px;border-radius:10px;border:1px solid #38383d;background:#1f1f22;font-weight:500;white-space:nowrap}
.btn.p{background:#98a3ff;color:#121213;border-color:#98a3ff}.btn.d{color:#ff9b9b}.btn.sq{width:44px;padding:0}
.pill{font-size:12px;padding:3px 10px;border-radius:999px;background:#29292d;white-space:nowrap}.pill.good{color:#8fe0a8}.pill.warn{color:#f0b37e}.pill.run{color:#98a3ff}
.stripe{border-inline-start:4px solid #98a3ff}.stripe.good{border-inline-start-color:#8fe0a8}.stripe.warn{border-inline-start-color:#f0b37e}.stripe.idle{border-inline-start-color:#55555c}
.field{min-height:44px;border:1px solid #38383d;border-radius:12px;padding:10px 14px;background:#121213;color:#94949c}
.msg{max-width:80%;padding:10px 14px;border-radius:14px;background:#1f1f22}.msg.me{background:rgba(152,163,255,.16);align-self:flex-start}
.cols{display:flex;gap:16px;align-items:flex-start}.cols>.col{flex:1;min-width:0;display:flex;flex-direction:column;gap:10px}
.tag{font-size:13px;font-weight:600;padding:2px 4px}.tag.old{color:#f0b37e}.tag.new{color:#8fe0a8}
.chips{display:flex;gap:6px;flex-wrap:wrap}.chips .pill{min-height:30px;display:inline-flex;align-items:center}
.menu{width:260px;max-width:100%;background:#1f1f22;border:1px solid #38383d;border-radius:12px;padding:6px;display:flex;flex-direction:column}.menu span{min-height:44px;display:flex;align-items:center;gap:10px;padding:0 12px;border-radius:8px}.menu span:first-child{background:#29292d}
.ltr{direction:ltr;unicode-bidi:isolate;display:inline-block}
.center{align-items:center;text-align:center;padding:28px 16px}
@media (max-width:700px){.side{display:none}.main{padding:12px}.cols{flex-direction:column}.msg{max-width:92%}}`;

const T = {
  he: {
    dir: "rtl", old: "ישן", nw: "חדש", side: ["שיחה חדשה", "תיקון בדיקות", "תכנית לטיול", "סיכום מסמך", "הגדרות"],
    t1: "תיקון הבדיקות שנכשלות", run: "● רץ · שלב 3 מתוך 5", me: "תקן את הבדיקות של מודול החיוב והרץ אותן שוב",
    a1: "קראתי 4 קבצים. הבדיקה נכשלת כי העיגול של המע״מ שונה. מעדכן את הפונקציה.",
    appr: "אישור: לערוך את billing/vat.ts", appm: "Claude Code · +6 −2 שורות", yes: "אשר", no: "דחה", ans: "✓ אושר על ידך · לפני רגע",
    stop: "עצור", box: "כתוב הודעה…", more: "עוד", send: "שלח",
    oldChips: ["מודל", "מצב", "הרשאות", "מחשבה", "קבצים", "תמונה", "מיקרופון", "תבנית", "נקה"],
    menu: ["קובץ מהמחשב", "תמונה או צילום מסך", "תיקייה של הפרויקט", "הקלטה קולית", "הדבק מהלוח"],
    menuTitle: "צירוף", moreItems: "מודל · מצב · הרשאות · מחשבה · תבנית · נקה", empty: "במה לעזור היום?",
    emptyM: "כתוב משימה, צרף קובץ או בחר תבנית. הכול נשמר ברשימת השיחות.", tpl: ["תיקון באג", "סיכום מסמך", "תכנית לטיול"],
    notes: ["כפתורים תמיד על המסך: 9 → 3", "התשובה לאישור נשארת בכרטיס, כלום לא אובד"],
  },
  en: {
    dir: "ltr", old: "Old", nw: "New", side: ["New chat", "Fix tests", "Trip plan", "Summarize doc", "Settings"],
    t1: "Fix the failing tests", run: "● Running · step 3 of 5", me: "Fix the billing module tests and run them again",
    a1: "Read 4 files. The test fails because VAT rounding changed. Updating the function.",
    appr: "Approval: edit billing/vat.ts", appm: "Claude Code · +6 −2 lines", yes: "Approve", no: "Decline", ans: "✓ Approved by you · just now",
    stop: "Stop", box: "Write a message…", more: "More", send: "Send",
    oldChips: ["Model", "Mode", "Permissions", "Thinking", "Files", "Image", "Mic", "Template", "Clear"],
    menu: ["File from computer", "Image or screenshot", "Project folder", "Voice recording", "Paste from clipboard"],
    menuTitle: "Attach", moreItems: "Model · Mode · Permissions · Thinking · Template · Clear", empty: "What can I help with today?",
    emptyM: "Write a task, attach a file or pick a template. Everything is saved in your chat list.", tpl: ["Fix a bug", "Summarize a doc", "Plan a trip"],
    notes: ["Always-visible buttons: 9 → 3", "The approval answer stays in the card, nothing is lost"],
  },
};

const shell = (l, inner) => `<div class="bd"><div class="app"><div class="side"><b>KesherAI</b>${l.side.map((s, i) => `<span class="${i === 1 ? "on" : ""}">${s}</span>`).join("")}</div><div class="main">${inner}</div></div></div>`;
const page = (l, lang, inner) => `<!DOCTYPE html><html lang="${lang}" dir="${l.dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body>${shell(l, inner)}</body></html>`;
const compare = (l, oldH, newH) => `<div class="cols"><div class="col"><span class="tag old">${l.old}</span>${oldH}</div><div class="col"><span class="tag new">${l.nw}</span>${newH}</div></div>`;

const head = (l) => `<div class="row"><h1 class="grow">${l.t1}</h1><span class="pill run">${l.run}</span></div>`;
const msgs = (l) => `<div class="msg me">${l.me}</div><div class="msg">${l.a1}</div>`;
const oldBox = (l) => `<div class="card inner"><div class="chips">${l.oldChips.map((c) => `<span class="pill">${c}</span>`).join("")}</div><div class="row"><div class="field grow">${l.box}</div><span class="btn p">${l.send}</span></div></div>`;
const newBox = (l) => `<div class="card inner"><div class="row"><span class="btn sq">＋</span><span class="btn sq">⋯</span><div class="field grow">${l.box}</div><span class="btn p">${l.send}</span></div><span class="m">${l.moreItems}</span></div>`;
const apprOpen = (l) => `<div class="card stripe warn"><b>${l.appr}</b><span class="m">${l.appm}</span><div class="row"><span class="btn p">${l.yes}</span><span class="btn">${l.no}</span></div></div>`;
const apprDone = (l) => `<div class="card stripe good"><b>${l.appr}</b><span class="m">${l.appm}</span><span class="pill good">${l.ans}</span></div>`;

const boards = [];
const add = (id, he, en, hv, enBody, height) => {
  for (const lang of ["he", "en"]) {
    const l = T[lang];
    const sfx = lang === "en" ? "En" : "";
    boards.push({
      id: id + sfx,
      title: (lang === "he" ? he : en + " (English)").slice(0, 160),
      titleEn: en,
      route: "/design/" + id.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase() + (lang === "en" ? "-en" : ""),
      hub: {},
      locale: lang,
      ...(id.endsWith("Phone") ? {} : { width: 1280 }),
      height,
      steps: [{ wait: ".bd" }],
      mocks: [{ url: "**/design/" + id.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase() + (lang === "en" ? "-en" : ""), contentType: "text/html; charset=utf-8", body: page(l, lang, (lang === "he" ? hv : enBody)(l)) }],
    });
  }
};
const same = (fn) => fn;

add("DesktopRedesignChat", "צ׳אט במחשב מחדש: סוכן רץ וכרטיס אישור שנענה במקום", "Desktop chat redesign: running agent, approval answered in place",
  same((l) => head(l) + compare(l, msgs(l) + apprOpen(l) + oldBox(l), msgs(l) + apprDone(l) + `<div class="row"><span class="btn d">${l.stop}</span></div>` + newBox(l))), 760);
add("DesktopRedesignChatAttach", "צ׳אט במחשב מחדש: תיבת ההודעה ותפריט הצירוף", "Desktop chat redesign: the message box and its attach menu",
  same((l) => compare(l, oldBox(l), newBox(l) + `<div class="menu"><b class="m" style="padding:6px 12px">${l.menuTitle}</b>${l.menu.map((x) => `<span>${x}</span>`).join("")}</div>`)), 620);
add("DesktopRedesignChatEmpty", "צ׳אט במחשב מחדש: שיחה חדשה ריקה", "Desktop chat redesign: an empty new chat",
  same((l) => compare(l, `<div class="card center"><h2>${l.empty}</h2></div>` + oldBox(l), `<div class="card center"><h2>${l.empty}</h2><span class="m">${l.emptyM}</span><div class="chips">${l.tpl.map((x) => `<span class="pill">${x}</span>`).join("")}</div></div>` + newBox(l))), 620);
add("DesktopRedesignChatPhone", "צ׳אט במחשב מחדש: אותו מסך ברוחב 390 פיקסלים", "Desktop chat redesign: the same screen at 390 px",
  same((l) => head(l) + msgs(l) + apprDone(l) + newBox(l) + `<span class="m">${l.notes[0]}</span><span class="m">${l.notes[1]}</span>`), 844);

writeFileSync(new URL("./desktop-redesign-chat.json", import.meta.url), JSON.stringify({ group: "המחשב · Computer", target: "hub", now: "2026-12-25T09:00:00Z", boards }, null, 1) + "\n");
console.log(boards.length, Math.max(...boards.map((b) => b.title.length)));
