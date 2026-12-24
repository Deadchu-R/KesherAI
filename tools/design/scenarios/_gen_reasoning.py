import json

CSS = ":root{--bg:#0f1115;--panel:#171a21;--panel2:#1e222c;--line:#2a2f3a;--text:#e8eaee;--muted:#9aa3b2;--accent:#7c9cff;--ok:#4cc38a;--warn:#f5b544;--err:#f26d6d;--radius:14px}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,'Segoe UI',sans-serif;padding:16px}h1{font-size:18px;margin:0 0 4px}.sub{color:var(--muted);font-size:13px;margin:0 0 16px}.card{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:16px}.card h2{font-size:15px;margin:0 0 4px}.hint{color:var(--muted);font-size:13px;margin:0 0 12px}.row{display:flex;gap:8px;flex-wrap:wrap}.chip{flex:1 1 120px;min-width:120px;background:var(--panel2);border:1px solid var(--line);border-radius:12px;padding:12px;text-align:start;color:var(--text);cursor:pointer}.chip b{display:block;font-size:14px}.chip span{color:var(--muted);font-size:12px}.chip.sel{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent) inset}.warn{margin-top:12px;border:1px solid var(--warn);background:#2a2113;border-radius:12px;padding:12px;font-size:13px}.warn b{color:var(--warn)}.ok{margin-top:12px;border:1px solid var(--ok);background:#12251c;border-radius:12px;padding:12px;font-size:13px}.ok b{color:var(--ok)}.meta{margin-top:12px;color:var(--muted);font-size:12px}.foot{margin-top:16px;color:var(--muted);font-size:12px}"

def page(lang, direction, h1, sub, h2, hint, chips, warn, meta, foot):
    rows = "".join(
        '<button class="chip%s"><b>%s</b><span>%s</span></button>' % (" sel" if sel else "", name, desc)
        for name, desc, sel in chips
    )
    return ('<!doctype html><html lang="%s" dir="%s"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            '<title>ReasoningPresetCard</title><style>%s</style></head><body>'
            '<h1>%s</h1><p class="sub">%s</p>'
            '<div class="card"><h2>%s</h2><p class="hint">%s</p>'
            '<div class="row">%s</div><div class="warn">%s</div>'
            '<p class="meta">%s</p></div><p class="foot">%s</p></body></html>'
            % (lang, direction, CSS, h1, sub, h2, hint, rows, warn, meta, foot))

he = page(
    "he", "rtl", "בחירת פריסט נימוק", "הגדרות · מודל מקומי",
    "פריסט מתמטיקה ונימוק", "אופציונלי. בלי פריסט, המודל עונה כרגיל.",
    [("ללא פריסט", "תגובה רגילה, מהירה", True),
     ("נימוק קל", "מחשבה קצרה לפני תשובה", False),
     ("נימוק עמוק", "מחשבה ארוכה, איטי יותר", False)],
    "<b>אזהרת KV-cache:</b> ב־GPU של 8 GB, נימוק עמוק עלול למלא את הזיכרון. מומלץ נימוק קל או הקטנת ההקשר.",
    "GPU: 8 GB · הקשר: 32K · KV-cache: ~6.1 GB",
    "השינוי נשמר אוטומטית.")

en = page(
    "en", "ltr", "Reasoning preset", "Settings · Local model",
    "Math and reasoning preset", "Optional. Without a preset, the model answers as usual.",
    [("No preset", "Normal, fast reply", True),
     ("Light reasoning", "Short thinking before answering", False),
     ("Deep reasoning", "Long thinking, slower", False)],
    "<b>KV-cache warning:</b> on an 8 GB GPU, deep reasoning may fill memory. Use light reasoning or a smaller context.",
    "GPU: 8 GB · Context: 32K · KV-cache: ~6.1 GB",
    "Changes save automatically.")

doc = {
    "boards": [{
        "height": {"desktop": 1700, "phone": 2300},
        "hub": {},
        "id": "ReasoningPresetCard",
        "mocks": [
            {"body": he,
             "title": "ReasoningPresetCard: בחירת פריסט נימוק, אזהרת KV-cache ל־8 GB · Preset picker, KV-cache warning for 8 GB",
             "url": "#/design/reasoning-preset-card"},
            {"body": en,
             "title": "ReasoningPresetCard: preset picker, KV-cache warning for 8 GB · בחירת פריסט נימוק, אזהרת KV-cache ל־8 GB",
             "url": "#/design/reasoning-preset-card"},
        ],
        "route": "/design/reasoning-preset-card",
        "steps": [{"wait": ".newest"}],
        "title": "ReasoningPresetCard: בחירת פריסט נימוק עם אזהרות KV-cache ל־GPU של 8–24 GB · Reasoning preset picker with KV-cache warnings for 8–24 GB GPUs",
    }],
    "group": "ReasoningPresetCard",
    "now": "2026-12-24",
    "target": "ReasoningPresetCard",
}

with open("tools/design/scenarios/reasoning-preset-card.json", "w", encoding="utf-8") as f:
    json.dump(doc, f, ensure_ascii=False, indent=2)
print("written")
