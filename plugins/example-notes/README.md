# Notes (example mod)

A KesherAI mod with no code to build: everything is in `kesher-plugin.json` and the `ui/` folder.

- **Page** `ui/notes.html`: appears in the sidebar as "Notes"; saves through `storage.set` and tidies the text with the user's chat model (`chat`).
- **Panel** `ui/summary.html`: a "Summary" button in every conversation's top bar; reads the conversation (`conversation`) and summarizes it.
- **Surface** `ui/note.html` + `ui/note-card.html` (`ui.surfaces`): a note opens inside the chat (card, side panel, full screen). The agent opens one with `open_in_chat` and `item: "#/s/example-notes/note/<id>"`; the page reads its item with `surface.item`, saves with `storage.set`, and asks the chat with `surface.ask`. `surface.selection { text }` tells the chat what is selected (the panel shows its own ask box under the page) and `surface.saved { label? }` shows "Saved" in the panel's bar.
- **Composer button** "Make it shorter": puts a ready prompt in the message box.

`ui/kesher.js` is the small client every page can copy. See [docs/PLUGINS.md](../../docs/PLUGINS.md) → Interface.

A plugin with code can return the address from a tool with `surfaceResult(text, plugin, surface, item)` from `@kesher/plugin-sdk` (it adds the sentence "The user sees it at #/s/…"). A card has a ⏸/▶ button: static cards are only a name (no page running), kept per surface on the device.
