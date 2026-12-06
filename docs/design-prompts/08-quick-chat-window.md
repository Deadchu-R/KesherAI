# Board QuickChatWindow: native tray quick chat (new)

Screen: the small window opened by the native tray (Ctrl+Alt+K or the tray item), served as `/quick`. A computer-only window, plus the tray menu; the phone sees only a note that this lives on the PC, and the in-chat card shows the tray status.

## What it does
A light chat box that opens from the tray, with no main window needed. It opens its pages with a one-time ticket, never the key.

## Content
- Window frame (about 420 x 560), no browser chrome: title "KesherAI quick chat" / "צ'אט מהיר של KesherAI", close button, a model chip (isolated LTR), a message list, a multiline input with Send, a mic button, "Open in KesherAI" link.
- Tray menu (separate frame): "Quick chat  Ctrl+Alt+K", "Open KesherAI", "Pause agents", "Status: 2 waiting for approval" with a count, "Quit". Both languages.
- States: empty (3 example chips), answering (streaming, Stop button), the server is off ("KesherAI is not running", button "Start"), a waiting approval line at the top with Approve / Deny, error with Retry.
- Notices from the tray (toast) frame: "Update ready" and "Approval waiting".
- Fallback badge: when the PowerShell tray is used, the menu has the same items (draw only a small label "Fallback tray").

## Layout
- 1280 only for the window and menu (draw them on a desktop-sized backdrop, dimmed, no glow); 390 frame: the in-chat card "Tray: running, quick chat Ctrl+Alt+K" with an "Open quick chat" button.
- Hebrew (RTL) and English for every frame; text never leaves its box; input is 16 px.
