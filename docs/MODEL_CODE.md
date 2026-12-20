# Model as code: screens (design first, Roee 20.12)

Status: the chat tool `model_code` is built (see RESEARCH_LOG 2026-12-20). The screen below is a **proposal**; it is not
built until it is approved.

## The loop (what the person sees)
1. The agent writes `build(api)` code. The step shows in the agent's actions view live: "Building the model", with the
   code folded away.
2. KesherAI renders the sheet (front, side, top, iso, one scale) and measures it. A card shows the sheet picture, a row
   per check (green pass / red fail with the value), and the triangle count and size.
3. The agent critiques the sheet and the checks in one or two lines and either iterates (a new card replaces the live
   one; older turns collapse to "turn 2 of 4") or stops.
4. When it stops: buttons **Open in 3D editor**, **Export** (GLB / OBJ / STL) and **Iterate** (a text box: "make the legs
   thinner"). The model's name is the folder `models/<name>/` in the chat's folder.

## Card (390 px, Hebrew and English)
- One column. Sheet picture full width (square), tap to enlarge. Under it: the size line (`1.2 x 0.78 x 0.6 m`), then the
  checks list (one line each, the failed first). Buttons in one row of at most three: Open, Export, Iterate.
- Hebrew reads right to left; the numbers and the file names stay left to right. Touch targets 44 px.
- The card is a chat card, so the phone and a remote browser show the same one; approve / iterate there is the same
  buttons. The GeoMeshy install asks first on the normal approval card ("Install the optional GeoMeshy side app").

## Rules
- Nothing is installed at app start. GeoMeshy (Python, pinned) is installed only when the agent first asks for it and the
  person approves; it never runs while a game runs.
- The built-in engine needs nothing and works offline.
