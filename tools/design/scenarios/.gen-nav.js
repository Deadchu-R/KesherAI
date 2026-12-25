const fs = require("fs");
const CSS = `*{box-sizing:border-box}body{margin:0;background:#121213;color:#ededee;font:15px/1.45 Rubik,Heebo,system-ui,sans-serif;overflow-wrap:anywhere}
h1{font-size:20px;margin:0}h2{font-size:16px;margin:0}
.card{background:#18181a;border:1px solid #2a2a2e;border-radius:14px;padding:14px 16px;display:flex;flex-direction:column;gap:8px;min-width:0}
.row{display:flex;align-items:center;gap:8px;min-width:0}.grow{flex:1;min-width:0}.m{color:#94949c;font-size:13px}
.pill{font-size:12px;padding:3px 10px;border-radius:999px;background:#29292d;white-space:nowrap}.pill.good{color:#8fe0a8}.pill.warn{color:#f0b37e}
.note{border:1px solid #f0b37e55;background:#f0b37e14;border-radius:10px;padding:10px 12px;font-size:13px}
.app{display:flex;min-height:100vh}.main{flex:1;min-width:0;padding:24px;display:flex;flex-direction:column;gap:12px}
.side{width:240px;flex:none;background:#18181a;border-inline-end:1px solid #2a2a2e;padding:16px 10px;display:flex;flex-direction:column;gap:4px;min-width:0}
.side.mini{width:64px;align-items:center;padding:16px 6px}
.side .brand{padding:6px 10px 10px;font-size:18px;font-weight:600}
.it{display:flex;align-items:center;gap:10px;min-height:44px;padding:0 12px;border-radius:9px;color:#c6c6cb;min-width:0;width:100%}
.it i{font-style:normal;width:22px;flex:none;text-align:center}.it span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.it.on{background:rgba(152,163,255,.13);color:#ededee}.it.sm{min-height:36px;font-size:14px;color:#94949c}
.mini .it{width:44px;justify-content:center;padding:0}.mini .it i{width:auto}
.hd{font-size:12px;color:#94949c;padding:10px 12px 2px}
.k{font-size:11px;color:#94949c;border:1px solid #38383d;border-radius:6px;padding:0 6px;flex:none}
.sep{height:1px;background:#2a2a2e;margin:6px 4px;width:calc(100% - 8px)}
.cmp{display:flex;gap:24px;padding:24px;align-items:flex-start}.cmp .col{flex:1;min-width:0;display:flex;flex-direction:column;gap:10px}
.frame{display:flex;border:1px solid #2a2a2e;border-radius:14px;overflow:hidden;background:#121213;min-width:0}
.tag{align-self:flex-start}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.chips{display:flex;flex-wrap:wrap;gap:6px}.chips span{padding:6px 12px;border-radius:999px;background:#1f1f22;border:1px solid #2a2a2e;font-size:14px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.msg{background:#1f1f22;border-radius:12px;padding:10px 14px;max-width:80%}.msg.me{align-self:flex-end;background:rgba(152,163,255,.13)}
.field{min-height:44px;border:1px solid #38383d;border-radius:12px;padding:10px 14px;background:#121213;color:#94949c}
.ph{padding:14px;display:flex;flex-direction:column;gap:10px}`;
const T = {
  he: {
    main: [["⌂", "בית"], ["💬", "צ׳אט"], ["☑", "משימות"], ["◈", "מודלים"], ["☰", "עוד"]],
    recent: "צ׳אטים אחרונים", pinned: "הקיצורים שלך", chats: ["תכנון הטיול ליוון", "באג בשרת המקומי", "סיכום מאמר על RAG", "רעיון למצגת"],
    pins: [["🖼", "תמונות"], ["🌐", "דפדפן"]],
    oldT: "התפריט היום", newT: "התפריט החדש", oldN: "ארבע קבוצות, כ-45 מסכים בתפריט אחד ארוך", newN: "חמישה מקומות, והשאר ב״עוד״",
    newChat: "+ צ׳אט חדש", search: "חיפוש בצ׳אטים", edit: "עריכת התפריט",
    moreT: "עוד", moreSub: "כל המסכים, מחולקים לקבוצות. שום דבר לא נעלם.",
    groups: [["יצירה", "🎨", ["תמונות", "כל מה שנוצר", "קנבס", "מצגות", "מסמכים", "גיליונות", "עדשה", "עיבוד תמונות באצווה", "זרימות עבודה של צמתים (ComfyUI)", "פרויקטי משחק", "Unreal Blueprints", "Unity", "Godot", "אימון מודלים"]],
      ["עבודה וידע", "📚", ["לימודים", "ראש פתוח", "ידע", "ספריות קוד ותיעוד", "מיני-אפליקציות", "היום שלי", "השוואת מודלים", "דפדפן", "טיולים", "תהליכי עבודה", "תיבת דואר", "תיבת משימות", "מחקרים", "ספריית מחקרים", "ריצות", "עבודה עצמית", "עיצוב"]],
      ["העוזר שלך", "🤖", ["פרסונות", "אנליזת מערכות יחסים", "סרטים בשבילך", "זיכרון", "פרומפטים", "תרגום", "קהילה", "שימוש ומאמן", "משימות מתוזמנות"]],
      ["מערכת והגדרות", "⚙", ["הורדות", "התאמה אישית", "בריאות המערכת", "Companion", "יומנים", "שליטה מרחוק", "עדכונים", "הגדרות"]]],
    moreNote: "משימות ומודלים נמצאים בתפריט הראשי ולכן לא חוזרים כאן.",
    oldGroups: ["יצירה", "עבודה וידע", "העוזר שלך", "מודלים והגדרות"], oldItems: ["תמונות", "כל מה שנוצר", "קנבס", "מצגות", "מסמכים", "גיליונות", "עדשה"], oldMore: "…ועוד כ-38 מסכים",
    hint: "חיפוש מסך או צ׳אט", kbd: "Ctrl+K",
    colT: "מכווץ לאייקונים", colN: "רחב 64 פיקסלים. ריחוף מציג את השם, לחיצה פותחת.",
    chatMsgs: ["אפשר לקצר את התוכנית ליומיים?", "כן. הנה גרסה של יומיים עם אתונה ודלפי."],
    phoneT: "במסך צר: התפריט נפתח מהצד", orderT: "הסדר והקיצורים שלך נשמרים", orderN: ["גרירה משנה את סדר הקיצורים", "הקיצורים שהצמדת נשארים מתחת לחמשת המקומות", "הסתרת מסך ב״עריכת התפריט״ מעבירה אותו ל״עוד״, לא מוחקת"],
    pill: "● מחובר"
  },
  en: {
    main: [["⌂", "Home"], ["💬", "Chat"], ["☑", "Tasks"], ["◈", "Models"], ["☰", "More"]],
    recent: "Recent chats", pinned: "Your shortcuts", chats: ["Planning the Greece trip", "Bug in the local server", "RAG paper summary", "Slides idea"],
    pins: [["🖼", "Images"], ["🌐", "Browser"]],
    oldT: "The menu today", newT: "The new menu", oldN: "Four groups, about 45 screens in one long menu", newN: "Five places, the rest under More",
    newChat: "+ New chat", search: "Search chats", edit: "Edit the menu",
    moreT: "More", moreSub: "Every screen, in groups. Nothing is lost.",
    groups: [["Create", "🎨", ["Images", "Everything made", "Canvas", "Slides", "Documents", "Sheets", "Lens", "Batch image tools", "Node workflows (ComfyUI)", "Game projects", "Unreal Blueprints", "Unity", "Godot", "Train models"]],
      ["Work and knowledge", "📚", ["Study", "Open mind", "Knowledge", "Code libraries and docs", "Mini-apps", "My day", "Compare models", "Browser", "Travel", "Pipelines", "Inbox", "Task inbox", "Research", "Research library", "Runs", "Self-work", "Design"]],
      ["Your assistant", "🤖", ["Personas", "Relationship analysis", "Films for you", "Memory", "Prompts", "Translate", "Community", "Usage & coach", "Scheduled"]],
      ["System and settings", "⚙", ["Downloads", "Customize", "Health", "Companion", "Logs", "Remote control", "Updates", "Settings"]]],
    moreNote: "Tasks and Models are in the main menu, so they are not repeated here.",
    oldGroups: ["Create", "Work and knowledge", "Your assistant", "Models and settings"], oldItems: ["Images", "Everything made", "Canvas", "Slides", "Documents", "Sheets", "Lens"], oldMore: "…and about 38 more screens",
    hint: "Find a screen or chat", kbd: "Ctrl+K",
    colT: "Collapsed to icons", colN: "64 px wide. Hover shows the name, a click opens it.",
    chatMsgs: ["Can the plan be cut to two days?", "Yes. Here is a two-day version with Athens and Delphi."],
    phoneT: "On a narrow screen: the menu opens from the side", orderT: "Your order and shortcuts are kept", orderN: ["Dragging changes the order of the shortcuts", "Pinned shortcuts stay under the five places", "Hiding a screen in Edit the menu moves it to More, it is not deleted"],
    pill: "● Connected"
  }
};
const nav = (L, o = {}) => {
  const t = T[L]; const mini = o.mini;
  let h = `<div class="side${mini ? " mini" : ""}"><div class="brand">${mini ? "K" : "KesherAI"}</div>`;
  t.main.forEach(([i, n], k) => { h += `<div class="it${k === (o.on ?? 1) ? " on" : ""}" title="${n}"><i>${i}</i>${mini ? "" : `<span>${n}</span>`}</div>`; });
  h += `<div class="sep"></div>`;
  if (!mini) {
    h += `<div class="hd">${t.pinned}</div>`; t.pins.forEach(([i, n]) => { h += `<div class="it sm"><i>${i}</i><span>${n}</span></div>`; });
    h += `<div class="hd">${t.recent}</div>`; t.chats.forEach((c, k) => { h += `<div class="it sm${k === 0 && o.chat ? " on" : ""}"><span>${c}</span></div>`; });
    h += `<div class="it" style="margin-top:auto;border:1px solid #38383d"><i>✎</i><span>${t.edit}</span></div>`;
  } else {
    t.pins.forEach(([i, n]) => { h += `<div class="it sm" title="${n}"><i>${i}</i></div>`; });
    h += `<div class="it sm" title="${t.recent}"><i>🕘</i></div><div class="it" style="margin-top:auto"><i>✎</i></div>`;
  }
  return h + "</div>";
};
const oldNav = (L) => {
  const t = T[L];
  let h = `<div class="side"><div class="brand">KesherAI</div><div class="it"><span>${t.newChat}</span></div><div class="it sm"><span>${t.search}</span></div>`;
  t.oldGroups.forEach((g, k) => {
    h += `<div class="hd">▾ ${g}</div>`;
    if (k === 0) { t.oldItems.forEach((i) => { h += `<div class="it sm"><span>${i}</span></div>`; }); h += `<div class="it sm"><span>${t.oldMore}</span></div>`; }
  });
  return h + "</div>";
};
const page = (L, body) => `<!DOCTYPE html><html lang="${L}" dir="${L === "he" ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${CSS}</style></head><body><div class="bd">${body}</div></body></html>`;
const chatMain = (L) => { const t = T[L]; return `<div class="main"><div class="row"><h1 class="grow">${t.chats[0]}</h1><span class="pill good">${t.pill}</span></div><div class="msg me">${t.chatMsgs[0]}</div><div class="msg">${t.chatMsgs[1]}</div><div class="field" style="margin-top:auto">${t.hint}</div></div>`; };
const kebab = (s) => s.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
const board = (id, L, title, titleEn, html, vp, h) => {
  const r = "/design/" + kebab(id) + (L === "en" ? "-en" : "");
  return { id: id + (L === "en" ? "En" : ""), title: title + (L === "en" ? " (אנגלית)" : ""), titleEn, route: r, hub: {}, locale: L, height: h, steps: [{ wait: ".bd" }], mocks: [{ url: "**" + r, contentType: "text/html; charset=utf-8", body: html }], viewports: [vp] };
};
const boards = [];
for (const L of ["he", "en"]) {
  const t = T[L];
  boards.push(board("DesktopRedesignNav", L, "עיצוב מחדש של תפריט המחשב: ישן לצד חדש", "Desktop menu redesign: old next to new",
    page(L, `<div class="cmp"><div class="col"><span class="pill warn tag">${t.oldT}</span><div class="frame" style="height:700px">${oldNav(L)}${chatMain(L)}</div><span class="m">${t.oldN}</span></div><div class="col"><span class="pill good tag">${t.newT}</span><div class="frame" style="height:700px">${nav(L, { chat: 1 })}${chatMain(L)}</div><span class="m">${t.newN}</span></div></div>`), "desktop", 820));
  boards.push(board("DesktopRedesignNavOpen", L, "תפריט המחשב החדש: פתוח, עם הצ׳אט הפתוח", "Desktop menu redesign: open, with the chat open",
    page(L, `<div class="app">${nav(L, { chat: 1 })}${chatMain(L)}</div><div style="position:fixed;inset-inline-end:24px;bottom:90px;width:300px" class="card"><b>${t.orderT}</b>${t.orderN.map((x) => `<span class="m">• ${x}</span>`).join("")}</div>`), "desktop", 760));
  boards.push(board("DesktopRedesignNavCollapsed", L, "תפריט המחשב החדש: מכווץ לאייקונים", "Desktop menu redesign: collapsed to icons",
    page(L, `<div class="app">${nav(L, { mini: 1, chat: 1 })}${chatMain(L)}</div><div style="position:fixed;inset-inline-end:24px;bottom:90px;width:300px" class="card"><b>${t.colT}</b><span class="m">${t.colN}</span></div>`), "desktop", 760));
  const more = `<div class="app">${nav(L, { on: 4 })}<div class="main"><div class="row"><h1 class="grow">${t.moreT}</h1><span class="k">${t.kbd}</span></div><div class="field">${t.hint}</div><span class="m">${t.moreSub}</span><div class="grid">${t.groups.map(([g, i, items]) => `<div class="card"><h2>${i} ${g}</h2><div class="chips">${items.map((x) => `<span>${x}</span>`).join("")}</div></div>`).join("")}</div><div class="note">${t.moreNote}</div></div></div>`;
  boards.push(board("DesktopRedesignNavMore", L, "תפריט המחשב החדש: מסך ״עוד״ עם כל המסכים בקבוצות", "Desktop menu redesign: the More screen, every screen in groups", page(L, more), "desktop", 900));
  const ph = `<div class="ph"><div class="row"><h1 class="grow">${t.chats[0]}</h1><span class="pill good">${t.pill}</span></div><div class="frame" style="flex-direction:column">${nav(L, { chat: 1 }).replace('class="side"', 'class="side" style="width:100%;border:0"')}</div><span class="m">${t.phoneT}</span></div>`;
  boards.push(board("DesktopRedesignNavPhone", L, "תפריט המחשב החדש במסך צר (390): נפתח מהצד", "Desktop menu redesign on a narrow screen (390 px)", page(L, ph), "phone", 900));
}
fs.writeFileSync(__dirname + "/desktop-redesign-nav.json", JSON.stringify({ group: "עיצוב מחדש · Redesign", target: "hub", now: "2026-12-25T09:00:00Z", boards }, null, 1) + "\n");
console.log(boards.map((b) => b.title.length + " " + b.route).join("\n"));
