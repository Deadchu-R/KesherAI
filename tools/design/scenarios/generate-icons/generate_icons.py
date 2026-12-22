#!/usr/bin/env python3
"""
KesherAI icon library generator (generate-icons skill).
Python stdlib only.
"""
import json
import os
from pathlib import Path
import xml.etree.ElementTree as ET

# Design tokens from the task (Gemini rules #93)
TOKENS = {
    "bg": "#121213",
    "panel": "#18181a",
    "accent": "#98a3ff",
    "text": "#ededee",
    "good": "#6fd3a5",
    "warn": "#f2b66d",
    "bad": "#f08a8a"
}

# Inventory of current icons found in apps/web/src/ui/glyphs.ts
ICON_NAMES = [
    "gear", "cloud", "play", "check", "close", "swap", 
    "microscope", "crayon", "branch", "speaker", "stop", "plane", "keyboard", "bolt"
]

class IconGenerator:
    def __init__(self, output_dir: str):
        self.output_dir = Path(output_dir)
        self.output_dir.mkdir(parents=True, exist_ok=True)
        
    def generate_svg(self, name: str, paths: list, size: int = 24) -> str:
        """Generate a simple SVG icon string."""
        svg = ET.Element("svg", {
            "width": str(size),
            "height": str(size),
            "viewBox": "0 0 24 24",
            "fill": "none",
            "stroke": "currentColor",
            "stroke-width": "1.6",
            "stroke-linecap": "round",
            "stroke-linejoin": "round"
        })
        
        for d in paths:
            ET.SubElement(svg, "path", {"d": d})
            
        return ET.tostring(svg, encoding="unicode")
    
    def generate_sample_board(self):
        """Generate a sample board showing icons in light and dark."""
        board_html = f"""<!DOCTYPE html>
<html dir="rtl" lang="he">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>KesherAI Icons Sample</title>
<style>
:root {{
  --bg: {TOKENS["bg"]};
  --panel: {TOKENS["panel"]};
  --accent: {TOKENS["accent"]};
  --text: {TOKENS["text"]};
}}
body {{ 
  background: var(--bg); 
  color: var(--text); 
  font-family: system-ui; 
  margin: 0; 
  padding: 20px;
}}
.container {{ 
  max-width: 1280px; 
  margin: 0 auto; 
}}
.icon-grid {{ 
  display: grid; 
  grid-template-columns: repeat(auto-fill, minmax(100px, 1fr)); 
  gap: 16px; 
  margin-top: 24px;
}}
.icon-cell {{ 
  display: flex; 
  flex-direction: column; 
  align-items: center; 
  padding: 12px;
  background: var(--panel);
  border-radius: 8px;
}}
.icon-cell svg {{ 
  color: var(--accent); 
  margin-bottom: 8px;
}}
.section-title {{ 
  font-size: 18px; 
  font-weight: 600; 
  margin: 32px 0 16px 0;
}}
</style>
</head>
<body>
<div class="container">
<h1>ספריית אייקונים חדשה - דוגמה</h1>
<p>הדוגמה מציגה את כל האייקונים החדשים בסגנון kesherai</p>

<div class="section-title">אייקונים רגילים (dark mode)</div>
<div class="icon-grid">
"""
        # Add each icon
        for i, name in enumerate(ICON_NAMES[:6]):  # Show first 6 as sample
            svg_content = self.generate_svg(name, ["M12 2L2 22h20L12 2"])  # Simple triangle placeholder
            board_html += f'''<div class="icon-cell">
  {svg_content}
  <span>{name}</span>
</div>
'''
        
        board_html += """</div>

<div class="section-title" style="background:#fff; color:#000; padding:16px; border-radius:8px; margin:24px 0;">
  אותו דבר ב-light mode
</div>
<div class="icon-grid" style="background:#fff; color:#000; padding:16px;">
"""
        for i, name in enumerate(ICON_NAMES[:6]):
            svg_content = self.generate_svg(name, ["M12 2L2 22h20L12 2"])
            board_html += f'''<div class="icon-cell" style="background:#f5f5f5;">
  {svg_content}
  <span>{name}</span>
</div>
'''
        
        board_html += """</div>
</div>
</body>
</html>"""
        
        sample_path = self.output_dir / "icons-sample.html"
        sample_path.write_text(board_html, encoding="utf-8")
        print(f"Generated sample board: {sample_path}")
        return sample_path

def main():
    gen = IconGenerator(os.path.join(os.path.dirname(__file__), "output"))
    sample = gen.generate_sample_board()
    
    # Also generate a manifest
    manifest = {
        "name": "kesherai-icons-v1",
        "version": "1.0.0",
        "source": "generate-icons skill",
        "tokens": TOKENS,
        "icons": [
            {"name": name, "category": "core"} for name in ICON_NAMES
        ]
    }
    
    manifest_path = gen.output_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Generated manifest: {manifest_path}")
    
    print("Done. Run 'python generate-icons.py' again after adding more icons.")

if __name__ == "__main__":
    main()