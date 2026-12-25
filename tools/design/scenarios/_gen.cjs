const fs = require("fs");
const css = `*{box-sizing:border-box}body{margin:0;background:#121213;color:#ededee;font:15px/1.45 Rubik,Heebo,system-ui,sans-serif;overflow-wrap:anywhere}
h1{font-size:20px;margin:0}
.wrap{display:flex;gap:20px;padding:20px;align-items:flex-start}.old{width:340px;flex:none;opacity:.85}.new{flex:1;min-width:0;display:flex;gap:16px;align-items:flex-start}
.side{width:230px;flex:none;background:#18181a;border:1px solid #2a2a2e;border-radius:14px;padding:12px;display:flex;flex-direction:column;gap:4px}
.side span{padding:9px 12px;border-radius:9px;color:#c6c6cb;min-height:40px;display:flex;align-items:center;gap:8px}.side span.on{background:rgba(152,163,255,.13);color:#ededee}
.main{flex:1;min-width:0;display:flex;flex-direction:column;gap:12px}
.card{background:#18181a;border:1px solid #2a2a2e;border-radius:14px;padding:14px 16px;display:flex;flex-direction:column;gap:8px;min-width:0}
.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}.grow{flex:1;min-width:0}
.m{color:#94949c;font-size:13px}.btn{min-height:44px;display:inline-flex;align-items:center;justify-content:center;padding:0 16px;border-radius:10px;border:1px solid #38383d;background:#1f1f22;font-weight:500;white-space:nowrap}
.btn.p{background:#98a3ff;color:#121213;border-color:#98a3ff}
.pill{font-size:12px;padding:3px 10px;border-radius:999px;background:#29292d;white-space:nowrap}.pill.good{color:#8fe0a8}.pill.warn{color:#f0b37e}.pill.idle{color:#94949c}
.stripe{border-inline-start:4px solid #98a3ff}.stripe.good{border-inline-start-color:#8fe0a8}.stripe.warn{border-inline-start-color:#f0b37e}.stripe.idle{border-inline-start-color:#55555c}
.field{min-height:44px;border:1px solid #38383d;border-radius:12px;padding:10px 14px;background:#121213;color:#94949c}
.sw{width:44px;height:26px;border-radius:13px;background:#38383d;flex:none;position:relative}.sw.on{background:#98a3ff}.sw i{position:absolute;top:3px;inset-inline-start:3px;width:20px;height:20px;border-radius:50%;background:#ededee}.sw.on i{inset-inline-start:21px}
.oldrow{display:flex;gap:8px;align-items:center;padding:6px 0;border-bottom:1px solid #2a2a2e;font-size:14px}.oldrow i{width:14px;height:14px;border:1px solid #94949c;border-radius:3px;flex:none}.oldrow i.on{background:#98a3ff;border-color:#98a3ff}
.chat{width:340px;flex:none;background:#18181a;border:1px solid #2a2a2e;border-radius:14px;padding:14px;display:flex;flex-direction:column;gap:8px}
.bubble{background:#1f1f22;border-radius:12px;padding:10px 12px}
.ph{padding:14px;display:flex;flex-direction:column;gap:10px}.chips{display:flex;gap:6px;overflow:hidden}.chips span{padding:8px 14px;border-radius:999px;background:#1f1f22;white-space:nowrap;min-height:40px;display:flex;align-items:center}.chips span.on{background:#29292d}
@media (max-width:600px){.wrap{flex-direction:column}.old,.side{width:auto}}`;
const T = {
  he: {
    old: "לפני", nw: "אחרי", search: "חיפוש בהגדרות",
    groups: ["⚙ כללי", "💬 צ'אטים", "🤖 סוכנים", "✅ אישורים", "📥 תיבת משימות", "🎓 לימודים", "📅 משימות מתוזמנות", "🔔 התראות"],
    gen: [["שם ופנייה", "שם ופנייה בלשון זכר", "פועל", "good", "כך KesherAI פונה אליך בכל הצ'אטים", 1], ["מודל לכל תפקיד", "צ'אט, תמונות, קול: הוגדרו 3 מתוך 4", "חסר אחד", "warn", "חסר מודל לתמונות; אפשר להוריד מוצע", 0], ["מודלים פעילים", "2 טעונים בזיכרון", "פועל", "good", "פריקה אוטומטית אחרי חוסר פעילות", 1], ["נתב אוטומטי", "בוחר מודל לפי החוזק של כל אחד", "כבוי", "idle", "מחליף מודל לפי סוג השאלה", 0], ["דיבור והקראה", "מיקרופון והקראת תשובות", "כבוי", "idle", "הקראה בקול רק כשמבקשים", 0]],
    inb: [["OpenCode Go", "פעיל", "פועל", "good", "מריץ משימות מהתיבה במודלים חינמיים", 1], ["שימוש במודלים חינמיים", "בתוך OpenCode Go", "פועל", "good", "חוסך מכסה בתשלום", 1], ["אימון על המידע (חינמי)", "ספק חינמי רשאי לאמן", "כבוי", "idle", "כבוי: המידע לא יישלח לאימון", 0], ["GhostCLI", "פעיל", "כבוי", "idle", "כבוי עד שמפעילים אותו", 0], ["Gemini קוד", "פעיל", "פועל", "good", "ענף נפרד ובלי דחיפה", 1], ["Claude Code", "פעיל", "פועל", "good", "מושך משימות שלא התחילו", 1], ["לשאול לפני הרצה", "Claude Code", "פועל", "warn", "אישור שלך לפני שמתחיל", 1]],
    oldGen: ["שם ופנייה", "מודל לכל תפקיד", "מודלים פעילים", "נתב אוטומטי", "דיבור והקראה"],
    oldInb: ["OpenCode Go פעיל", "מודלים חינמיים", "אימון חינמי", "GhostCLI פעיל", "Gemini קוד פעיל", "Claude Code פעיל", "לשאול לפני הרצה"],
    chatq: "איך משנים מודל?", chata: "פתח הגדרות › כללי › מודל לכל תפקיד.", open: "פתח בהגדרות",
  },
  en: {
    old: "Before", nw: "After", search: "Search settings",
    groups: ["⚙ General", "💬 Chats", "🤖 Agents", "✅ Approvals", "📥 Task inbox", "🎓 Study", "📅 Scheduled", "🔔 Notifications"],
    gen: [["Name and address", "Masculine address form", "On", "good", "How KesherAI addresses you in every chat", 1], ["Model per job", "Chat, images, voice: 3 of 4 set", "1 missing", "warn", "No image model yet; a suggested one can be downloaded", 0], ["Active models", "2 loaded in memory", "On", "good", "Unloads itself after idle time", 1], ["Auto router", "Picks a model by each one's strengths", "Off", "idle", "Switches model by the kind of question", 0], ["Speech and read aloud", "Microphone and reading answers", "Off", "idle", "Reads aloud only when asked", 0]],
    inb: [["OpenCode Go", "Active", "On", "good", "Runs inbox tasks on free models", 1], ["Use free models", "Inside OpenCode Go", "On", "good", "Saves paid quota", 1], ["Training on data (free)", "Free provider may train", "Off", "idle", "Off: data is not sent for training", 0], ["GhostCLI", "Active", "Off", "idle", "Off until you turn it on", 0], ["Gemini code", "Active", "On", "good", "Separate branch, no push", 1], ["Claude Code", "Active", "On", "good", "Pulls tasks that have not started", 1], ["Ask before running", "Claude Code", "On", "warn", "Your approval before it starts", 1]],
    oldGen: ["Name and address", "Model per job", "Active models", "Auto router", "Speech and read aloud"],
    oldInb: ["OpenCode Go on", "Free models", "Free training", "GhostCLI on", "Gemini code on", "Claude Code on", "Ask before running"],
    chatq: "How do I change a model?", chata: "Open Settings › General › Model per job.", open: "Open in settings",
  },
};
const oldCol = (L, names, sw) => `<div class="old card"><b>${L.old}</b>` + names.map((n, i) => `<div class="oldrow"><i class="${sw[i] ? "on" : ""}"></i>${n}</div>`).join("") + `</div>`;
const cards = (rows) => rows.map((r) => `<div class="card stripe ${r[3]}"><div class="row"><b class="grow">${r[0]}</b><span class="pill ${r[3]}">${r[2]}</span><span class="sw ${r[5] ? "on" : ""}"><i></i></span></div><span class="m">${r[1]}</span><span class="m">${r[4]}</span></div>`).join("");
const side = (L, i) => `<div class="side">` + L.groups.map((g, k) => `<span class="${k == i ? "on" : ""}">${g}</span>`).join("") + `</div>`;
const page = (lang, body) => `<!DOCTYPE html><html lang="${lang}" dir="${lang == "he" ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><div class="bd">${body}</div></body></html>`;
const desk = (g) => (lang) => {
  const L = T[lang], rows = g ? L.inb : L.gen;
  return page(lang, `<div class="wrap">${oldCol(L, g ? L.oldInb : L.oldGen, rows.map((r) => r[5]))}<div class="new">${side(L, g ? 4 : 0)}<div class="main"><b>${L.nw}</b><div class="field">🔍 ${L.search}</div>${cards(rows)}</div></div></div>`);
};
const phone = (lang) => { const L = T[lang]; return page(lang, `<div class="ph"><h1>${L.groups[0].slice(2)}</h1><div class="field">🔍 ${L.search}</div><div class="chips">${L.groups.slice(0, 3).map((g, i) => `<span class="${i ? "" : "on"}">${g}</span>`).join("")}</div>${cards(L.gen.slice(0, 3))}</div>`); };
const inchat = (lang) => { const L = T[lang]; return page(lang, `<div class="wrap"><div class="chat"><div class="bubble">${L.chatq}</div><div class="bubble">${L.chata}</div><span class="btn p">${L.open}</span></div><div class="new"><div class="main"><b>${L.nw}</b>${cards(L.gen.slice(1, 2))}</div></div></div>`); };
const defs = [["General", "כללי", "General group", desk(0), "desktop"], ["Inbox", "קבוצת תיבת משימות", "Task inbox group", desk(1), "desktop"], ["Phone", "טלפון 390 פיקסל", "phone 390 px", phone, "phone"], ["InChat", "מתוך הצ'אט", "from the chat", inchat, "desktop"]];
const boards = [];
for (const [id, he, en, fn, vp] of defs) for (const lang of ["he", "en"]) {
  const route = "/design/desktop-redesign-settings-" + id.toLowerCase() + (lang == "en" ? "-en" : "");
  boards.push({ id: "DesktopRedesignSettings" + id + (lang == "en" ? "En" : ""), title: `הגדרות במחשב מחדש: ${he}, ישן לצד חדש` + (lang == "en" ? " (אנגלית)" : ""), titleEn: `Computer settings redesign: ${en}, old next to new`, route, hub: {}, locale: lang, height: vp == "phone" ? 844 : 900, steps: [{ wait: ".bd" }], mocks: [{ url: "**" + route, contentType: "text/html; charset=utf-8", body: fn(lang) }], viewports: [vp] });
}
fs.writeFileSync(__dirname + "/desktop-redesign-settings.json", JSON.stringify({ group: "מחשב · Computer", target: "hub", now: "2026-12-23T09:00:00Z", boards }, null, 1));
console.log(boards.length, Math.max(...boards.map((b) => b.title.length)));
