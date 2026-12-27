# ModelPanel — חלונית המודל התלת ממדי

Boards for `apps/web/src/ModelPanel.tsx` (the 3D model card and the model panel in the chat's side panel), at the state of commit `aa865be` on `main` ("U6 group 4: model menu, model panel and MCP buttons use Button/IconButton"). Each frame has a Hebrew RTL and an English LTR version at 390 px (phone), and a section `id="in-chat"` (and `id="in-chat-en"`) that shows the panel inside the chat, at most 560 px wide.

The change: every `<button>` in the file is now the shared `Button` from `./ui/Button`: the card (`ModelCard`), the turntable and wireframe toggles, the live/static switch, the editor link, the parts and materials rows and the Ask button. Handlers, roles and `aria-pressed` are the same. `.ghost` became `variant="quiet"`, `.primary` became `variant="primary"`. The light `<select>` is unchanged.

## Frames

| Frame | Device | Board title (עברית) | Board title (English) |
| --- | --- | --- | --- |
| PhoneHe (`id="phone-he"`) | Phone, 390 px | טלפון 390 בעברית: חלונית המודל, לפני ואחרי, כל הכפתורים בכפתור האחיד | Phone 390 in Hebrew: the model panel, before and after, every button on the shared Button |
| PhoneEn (`id="phone-en"`) | Phone, 390 px | Phone 390 in English: the model panel, before and after, every button on the shared Button | Phone 390 in English: the model panel, before and after, every button on the shared Button |
| InChatHe (`id="in-chat"`) | In-chat, up to 560 px | בתוך הצ'אט בעברית: חלונית המודל בפאנל הצד, אותם כפתורים בגובה 44 פיקסלים | In the chat in Hebrew: the model panel in the side panel, the same buttons at 44 px |
| InChatEn (`id="in-chat-en"`) | In-chat, up to 560 px | In the chat in English: the model panel in the side panel, the same buttons at 44 px | In the chat in English: the model panel in the side panel, the same buttons at 44 px |

## Before and after

The phone boards show the old panel (plain buttons, 32 px, own `.on`/`.ghost`/`.primary` classes) next to the new one (`.btn.ui-btn`, 44 px touch target on a phone, `.ui-btn-quiet` for the editor link, `.ui-btn-primary` for Ask). The in-chat boards show only the new look.

## Layout

- Tools row wraps (`flex-wrap`); toggles keep `aria-pressed`, the pressed one uses `--accent-soft` fill and `--accent` text, never colour alone (the ⟳ / ▦ glyph stays).
- Parts and materials rows are `Button`s with `tree-row file`, `dir="ltr"`, 44 px high, the picked row `.on`.
- Ask row: picked name, input (`min-width: 0`), primary Ask button; disabled until a part is picked and text is typed.
- 390 px: no horizontal scroll; the lists stay two columns on the board (the real panel stacks them under 600 px). Tokens only (`--panel`, `--panel-2`, `--border`, `--accent`, `--accent-soft`, `--muted`, `--sp-*`).

## Copy

| Element | Hebrew | English |
| --- | --- | --- |
| Turntable | סיבוב | Turntable |
| Wireframe | רשת | Wireframe |
| Static / live | תמונה סטטית / תצוגה חיה | Static picture / Live view |
| Editor | עריכה בעורך התלת ממד | Edit in the 3D editor |
| Parts / Materials | חלקים / חומרים | Parts / Materials |
| Ask | שאלה | Ask |
| Input placeholder | שאלו על החלק הזה… | Ask about this part… |

## Check (acceptance)

Open each frame at 390 px, in Hebrew RTL and English LTR, and the in-chat sections at up to 560 px: no horizontal scroll (`scrollWidth <= clientWidth`), every button at least 44 px high in the new look, no hard-coded colours outside the `:root` token block.
