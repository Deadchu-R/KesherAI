# StudyBoardTutor — מורה על לוח לבן (design first, not built, not rendered)

Category 14 (Study), research r-20261215-180 item 14. Idea from whiteboard-ai-tutor (MIT); the protocol code is
KesherAI's own (`packages/shared/src/study-board.ts`). This board is the design to approve before any page is built;
there is no JSON scenario yet because the route does not exist (a scenario for a missing route fails the renderer).

## Where it lives
- A new tab "🧑‍🏫 לוח" / "Board" in the lecture view (`#/study/<course>/l/<lecture>`), next to "🧩 עזרים", and a
  "Teach me on the board" button on a course page (topic typed by her, or "from this PDF" for an uploaded lecture).
- The same page opens from a chat card (Study surface, `page-surface.ts`), in the phone app and in remote.

## Frames (each in Hebrew RTL and English LTR, at 1280 px and 390 px)
1. **Start**: topic field (prefilled with the lecture title), model picker (the chat's own providers: Gemini, Codex,
   local Qwen…; no Claude key is ever asked for), "Voice" switch (off by default), "Start lesson". Under the button one
   line: model name, estimated cost ("free, on this computer" for local).
2. **Teaching**: the board fills the width (1000×700 logical, scaled; on the phone landscape-friendly, pinch to zoom).
   Strokes appear as handwriting: Hebrew written right to left from its x, formulas in KaTeX (LTR inside RTL),
   drawings traced. Under the board: the narration caption (always shown, voice or not), a progress strip, and three
   buttons: ⏸ Pause, ✋ "Ask" (interrupt), ⏹ Stop. Touch targets ≥ 44 px.
3. **Interrupt**: "Ask" pauses the player, opens a one-line question field (mic button on the phone). Sending posts
   `boardStateForModel(...)` + the question; the model's next steps continue on the same board (it may erase).
4. **End**: "Save as PDF" (one page per board snapshot taken before each big erase + the narration as text; desktop
   uses Electron `printToPDF`, the phone and remote use the browser print sheet), "Save to this lecture" (board
   snapshots as pictures + narration into the lecture notes, so Aids, Quiz and Review use it), "Make cards from it".
5. **Bad model output**: if over 30 % of lines are not steps (`feedBoardChunk().skipped`), a calm notice "this model
   does not draw well, try another" with the model picker; whatever drew stays.

## Not in the first slice
Free-hand ink by the student on the board (later, with r-20261215-156 inkworks), images from the PDF placed on the
board, a sources pane from SurfSense-style search (r-20261215-161), sharing a lesson link.
