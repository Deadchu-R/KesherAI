import json

CSS = """*{box-sizing:border-box}body{margin:0;background:#0f1117;color:#e8eaed;font-family:system-ui,sans-serif}.lc{max-width:980px;margin:0 auto;padding:16px}.top{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.top b{font-size:18px}.file{font-family:ui-monospace,monospace;font-size:13px;color:#9aa3b5}.live{margin-inline-start:auto;background:#3b5bdb;color:#fff;border-radius:999px;padding:4px 10px;font-size:12px}.ctl{display:flex;gap:6px;flex-wrap:wrap;margin:12px 0}.ctl span{min-height:44px;display:grid;place-items:center;padding:0 14px;border-radius:10px;background:#1b1e27;color:#cdd}.ctl span.on{background:#3b5bdb;color:#fff}.wrap{display:flex;gap:12px;flex-wrap:wrap}.code{flex:2 1 480px;background:#12141a;border:1px solid #262a35;border-radius:12px;padding:12px;overflow:auto}.line{display:flex;gap:10px;font-family:ui-monospace,monospace;font-size:13px;line-height:1.9;white-space:pre}.g{width:28px;text-align:end;color:#5b6478;flex:none}.add{background:rgba(99,230,190,.12)}.del{background:rgba(255,107,107,.12);text-decoration:line-through}.caret{margin-inline-start:auto;font-family:system-ui,sans-serif;font-size:11px;border-radius:999px;padding:2px 8px;flex:none}.claude{background:#a5b4ff;color:#111}.ghost{background:#63e6be;color:#111}.codex{background:#ffa94d;color:#111}.side{flex:1 1 280px;background:#1b1e27;border-radius:12px;padding:12px}.side h2{font-size:14px;margin:0 0 10px}.grp{font-size:12px;color:#9aa3b5;margin:10px 0 6px}.ev{display:flex;gap:8px;align-items:center;font-size:13px;padding:6px 0;border-top:1px solid #262a35}.ev i{width:9px;height:9px;border-radius:50%;flex:none}.ev .m{margin-inline-start:auto;color:#9aa3b5;font-size:12px}.auth{margin-top:12px;font-size:12px;color:#9aa3b5;border-top:1px solid #262a35;padding-top:10px}"""

CODE = """<div class='code' dir='ltr'>
<div class='line'><span class='g'>11</span><code>export function Conversation() {</code></div>
<div class='line'><span class='g'>12</span><code>  const [events, setEvents] = useState([]);</code><span class='caret claude'>Claude Code</span></div>
<div class='line add'><span class='g'>13</span><code>  const [follow, setFollow] = useState(true);</code><span class='caret ghost'>GhostCLI</span></div>
<div class='line del'><span class='g'>14</span><code>  const power = held * 30;</code></div>
<div class='line add'><span class='g'>14</span><code>  const power = held * 30; // capped below</code><span class='caret codex'>Codex</span></div>
<div class='line'><span class='g'>15</span><code>  return &lt;Editor events={events} follow={follow} /&gt;;</code></div>
</div>"""

def board(lang, title, title_en, route, url, heading, live, controls, grp, evs, commit_grp, auth):
    if lang == "he":
        head = f"<!DOCTYPE html><html lang='he' dir='rtl'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><style>{CSS}</style></head><body><div class='lc'><div class='top'><b>{heading}</b><span class='file'>apps/web/src/pages/Conversation.tsx</span><span class='live'>{live}</span></div><div class='ctl'>{controls}</div><div class='wrap'>{CODE}<div class='side'><h2>זרם אירועים</h2>{grp}{evs}<div class='grp'>{commit_grp}</div><div class='auth'>{auth}</div></div></div></div></body></html>"
    else:
        head = f"<!DOCTYPE html><html lang='en' dir='ltr'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><style>{CSS}</style></head><body><div class='lc'><div class='top'><b>{heading}</b><span class='file'>apps/web/src/pages/Conversation.tsx</span><span class='live'>{live}</span></div><div class='ctl'>{controls}</div><div class='wrap'>{CODE}<div class='side'><h2>Event stream</h2>{grp}{evs}<div class='grp'>{commit_grp}</div><div class='auth'>{auth}</div></div></div></div></body></html>"
    return {
        "id": "LiveCodeEditorHe" if lang == "he" else "LiveCodeEditorEn",
        "title": title,
        "titleEn": title_en,
        "route": route,
        "locale": lang,
        "viewports": ["desktop", "phone"],
        "height": {"desktop": 900, "phone": 1150},
        "steps": [{"wait": ".lc"}],
        "mocks": [{"url": url, "contentType": "text/html; charset=utf-8", "body": head}],
    }

he_controls = "<span class='on'>עוקב אחרי הסמן</span><span>השהה</span><span>מהירות ×1</span><span>דלג לצעד הבא</span><span>קפוץ ל-commit a1b2c3d</span>"
en_controls = "<span class='on'>Follow caret</span><span>Pause</span><span>Speed ×1</span><span>Skip to next step</span><span>Jump to commit a1b2c3d</span>"
he_grp = "<div class='grp'>פרומפט p-7 · Claude Code · מקובץ לפי פרומפט</div>"
en_grp = "<div class='grp'>Prompt p-7 · Claude Code · grouped by prompt</div>"
he_evs = ("<div class='ev'><i style='background:#a5b4ff'></i>edit · שורה 12 · seq 42<span class='m'>לפני 3 שנ׳</span></div>"
          "<div class='ev'><i style='background:#63e6be'></i>edit · שורה 13 · seq 43<span class='m'>לפני 2 שנ׳</span></div>"
          "<div class='ev'><i style='background:#ffa94d'></i>caret · שורה 14 · seq 44<span class='m'>עכשיו</span></div>")
en_evs = ("<div class='ev'><i style='background:#a5b4ff'></i>edit · line 12 · seq 42<span class='m'>3s ago</span></div>"
         "<div class='ev'><i style='background:#63e6be'></i>edit · line 13 · seq 43<span class='m'>2s ago</span></div>"
         "<div class='ev'><i style='background:#ffa94d'></i>caret · line 14 · seq 44<span class='m'>now</span></div>")

doc = {
    "group": "סוכנים · Agents",
    "now": "2026-12-18T10:00:00Z",
    "boards": [
        board("he", "צפייה חיה בקוד: עורך עם סמן לכל סוכן, follow, השהיה וקפיצה ל-commit",
              "Live code view: editor with a caret per agent, follow, pause and jump to commit",
              "#/design/live-code", "**/design/live-code", "צפייה חיה בקוד", "● חי", he_controls, he_grp, he_evs,
              "commit a1b2c3d · מקושר לפרומפט p-7", "127.0.0.1 בלבד · טוקן קצר-חיים · בלי צופה — כלום לא רץ"),
        board("en", "Live code view, in English: editor with a caret per agent, follow, pause and jump to commit",
              "Live code view, in English: editor with a caret per agent, follow, pause and jump to commit",
              "#/design/live-code-en", "**/design/live-code-en", "Live code view", "● LIVE", en_controls, en_grp, en_evs,
              "commit a1b2c3d · linked to prompt p-7", "127.0.0.1 only · short-lived token · no watcher — nothing runs"),
    ],
}

with open("tools/design/scenarios/live-code.json", "w", encoding="utf-8") as f:
    json.dump(doc, f, ensure_ascii=False, indent=1)
    f.write("\n")
print("written")
