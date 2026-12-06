# Board GeminiBatch: "Copy many for Gemini" card (new)

Screen: Tasks, on every tab (Designs, Research, Deep Research, Gemini code): a selection bar and a batch card. Also from the phone, and as an in-chat surface (`gemini_batch_status`).

## What it does
One selection across design, research, Deep Research and Gemini code tasks becomes ONE batch prompt on the clipboard (split into several copies when too long). One state model: Waiting, In progress at Gemini, Done / Returned. A limit of items waiting at Gemini at once.

## Content
- Selection bar (appears when 1+ items are ticked): "N selected" / "נבחרו N", Select all, "Only waiting", "Per category" menu, primary "Copy for Gemini" / "העתק ל-Gemini".
- Split buttons when too long: "Copy 1 of 3", "Copy 2 of 3", "Copy 3 of 3" (each marks its items as asked after it is copied; a copied one shows a check and the word "Copied").
- Limit line: "At Gemini now: 7 of 10" with a thin bar, an inline stepper to raise the limit (also in Settings), and a blocked state ("The limit is reached, wait for returns or raise it").
- Section "In progress at Gemini" / "בעבודה ב-Gemini": each row has its `#n` number FIRST in the name, kind chip (design / research / deep / code), time since asked, and three buttons: "Mark done" / "Return to waiting" / "Copy again".
- Mixed-kind row examples with the number first: `#76 Feature gaps vs competitors`, `#r-26 Picker board`.
- States: nothing selected (hint), limit reached, empty In-progress section, copy failed (clipboard blocked) with a "Show the text" fallback, done.

## Layout
- 1280: bar pinned to the top of the list; the In-progress section is a table.
- 390: the bar is a bottom sheet in the thumb zone (primary button full width), rows are two lines, buttons wrap in a row of three 44 px targets; no text escapes.
- Draw: selection bar, limit reached, split copies, In progress section, error. Hebrew and English at both widths; the in-chat card (counts per state + "Open the batch").
