# QuickChatWindow — local-only lock and context chip

Board for the tray quick chat (`docs/design-prompts/08-quick-chat-window.md`). Hebrew RTL at 390 px and 1280 px, plus
a section `id="in-chat"` ("בתוך הצ'אט"), up to 560 px wide.

- **Local-only lock (מקומי בלבד):** a switch. When on, the model list shows only local CPU/GPU models; cloud models are
  dimmed, `aria-disabled`, and marked "בענן, חסום" with a ⛔ mark. The header shows a lock pill with the words
  "מקומי בלבד" (never colour alone).
- **Context chip:** clipboard or selection text shown before send, one line with ellipsis, a 44 px close button (✕).
- Model names are isolated with `bdi dir="ltr"`; input is 16 px; targets are at least 44 px.
