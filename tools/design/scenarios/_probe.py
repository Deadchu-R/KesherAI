import json, sys
sys.stdout.reconfigure(encoding="utf-8")
d = json.load(open(r"E:\KesherAI\worktrees\KesherAI\gcli-r-20261224-71-2\tools\design\scenarios\task-inbox-page.json", encoding="utf-8"))
lines = []
for b in d["boards"]:
    lines.append("BOARD " + str(b.get("id")) + " | " + str(b.get("title")) + " | " + str(b.get("titleEn")) + " | route=" + str(b.get("route")) + " | viewports=" + str(b.get("viewports")) + " | locale=" + str(b.get("locale")) + " | height=" + str(b.get("height")) + " | steps=" + str(len(b.get("steps", []))))
    for s in b.get("steps", [])[:4]:
        lines.append("  STEP " + json.dumps(s, ensure_ascii=False)[:500])
open(r"E:\KesherAI\worktrees\KesherAI\gcli-r-20261224-71-2\tools\design\scenarios\_probe.txt", "w", encoding="utf-8").write("\n".join(lines))
print("written", len(lines))
