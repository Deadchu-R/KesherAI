# KesherAI Icon Library - Generate Icons Skill

This directory contains the generate-icons skill for creating original KesherAI icons from design tokens.

## What it does

The script `generate_icons.py`:
1. Reads design tokens from the task (Gemini rules #93)
2. Scans existing icon inventory from `apps/web/src/ui/glyphs.ts`
3. Generates SVG icons with consistent stroke width and styling
4. Creates a sample board showing icons in both dark and light modes
5. Outputs a manifest with metadata

## Usage

```bash
cd tools/design/scenarios
python generate-icons/generate_icons.py
```

Output files:
- `icons-sample.html` - visual comparison board (dark + light, desktop + phone)
- `manifest.json` - icon list and metadata

## Integration

After Roee approves the samples on the design canvas, the icons will be:
1. Built as full set (SVG sprite)
2. Wired as one shared component in React
3. Checked for text/icon escape at 390px and 1280px
4. Tested on phone via remote control

## Notes

- Python stdlib only (no external dependencies)
- Follows KesherAI design rules: line icons, currentColor, 1.6 stroke width
- Hebrew/English dual-mode display
- No copied paths from other projects - all drawn from scratch