//! kesher-tray: the Kesher Companion's native tray icon (Rust `tray-icon`), about 1 MB and a few MB of memory, in
//! place of the PowerShell NotifyIcon (a whole .NET runtime kept in memory).
//!
//! The Companion (Node) starts it as a child and talks to it through its input and output in lines of JSON, the same
//! protocol as the PowerShell tray (see `protocol.rs`), so the menu stays built in one place (`trayMenu` in
//! `packages/companion/src/tray.ts`) and the PowerShell tray stays as the fallback when this file is missing.
//! It also registers the quick-chat hotkey (Ctrl+Alt+K) and reports it as the click `quick-chat`; the Companion then
//! opens its small quick-chat window (`/quick`), which talks to the Companion's own local API with its key. This
//! program never holds the key and opens no port.
//!
//! It closes when the Companion says `exit` or when its input closes (the Companion is gone).

#![cfg_attr(windows, windows_subsystem = "windows")]

mod protocol;

use global_hotkey::hotkey::{Code, HotKey, Modifiers};
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use protocol::{Entry, Incoming, TrayState};
use std::collections::HashSet;
use std::io::{BufRead, Write};
use tao::event::{Event, StartCause};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tray_icon::menu::{Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};

/// What wakes the event loop.
enum UserEvent {
    /// A message from the Companion.
    Line(Incoming),
    Menu(MenuEvent),
    Tray(TrayIconEvent),
    Hotkey(GlobalHotKeyEvent),
}

/// Writes one line to the Companion (ignored when it is gone: the input closing ends this program soon after).
fn emit(line: &str) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

/// The round icon for a state.
fn icon(state: TrayState) -> Option<Icon> {
    Icon::from_rgba(protocol::circle_rgba(32, protocol::state_color(state)), 32, 32).ok()
}

/// Builds the native menu from the lines to draw.
fn build_menu(entries: &[Entry]) -> Menu {
    let menu = Menu::new();
    for e in entries {
        let _ = match e {
            Entry::Separator => menu.append(&PredefinedMenuItem::separator()),
            Entry::Item { id: Some(id), label, enabled } => menu.append(&MenuItem::with_id(MenuId::new(id), label, *enabled, None)),
            Entry::Item { id: None, label, .. } => menu.append(&MenuItem::new(label, false, None)),
        };
    }
    menu
}

/// Shows a notice (the PowerShell tray's balloon). In its own thread: the OS call may take a moment.
fn notify(title: String, text: String) {
    std::thread::spawn(move || {
        let _ = notify_rust::Notification::new().summary(&title).body(&text).show();
    });
}

fn main() {
    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();

    // The Companion's input, read in its own thread (a blocking read in the loop's thread would freeze the icon).
    let proxy = event_loop.create_proxy();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if let Some(m) = protocol::parse_line(&line)
                && proxy.send_event(UserEvent::Line(m)).is_err()
            {
                return;
            }
        }
        let _ = proxy.send_event(UserEvent::Line(Incoming::Exit));
    });

    let p = event_loop.create_proxy();
    // muda (the menu crate) wants its handler in an Arc.
    MenuEvent::set_event_handler(Some(std::sync::Arc::new(move |e: MenuEvent| {
        let _ = p.send_event(UserEvent::Menu(e));
    })));
    let p = event_loop.create_proxy();
    TrayIconEvent::set_event_handler(Some(move |e: TrayIconEvent| {
        let _ = p.send_event(UserEvent::Tray(e));
    }));
    let p = event_loop.create_proxy();
    GlobalHotKeyEvent::set_event_handler(Some(move |e: GlobalHotKeyEvent| {
        let _ = p.send_event(UserEvent::Hotkey(e));
    }));

    // The quick-chat hotkey. Another program may own it already: then the menu item still opens the window.
    let hotkey = HotKey::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyK);
    let hotkeys = GlobalHotKeyManager::new().ok();
    let hotkey_on = hotkeys.as_ref().is_some_and(|m| m.register(hotkey).is_ok());
    emit(if hotkey_on { "info:hotkey-on" } else { "info:hotkey-off" });

    let mut tray: Option<TrayIcon> = None;
    let mut state = TrayState::Off;
    let mut drawn: Vec<Entry> = Vec::new();
    let mut clickable: HashSet<String> = HashSet::new();

    event_loop.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        match event {
            // The icon is made once the loop runs (macOS needs that; harmless elsewhere).
            Event::NewEvents(StartCause::Init) => {
                let mut b = TrayIconBuilder::new().with_tooltip("Kesher Companion").with_menu_on_left_click(false).with_menu(Box::new(Menu::new()));
                if let Some(i) = icon(state) {
                    b = b.with_icon(i);
                }
                match b.build() {
                    Ok(t) => tray = Some(t),
                    Err(_) => {
                        // No tray area: tell the Companion and leave, so it can fall back to the PowerShell tray.
                        emit("info:tray-failed");
                        *flow = ControlFlow::Exit;
                    }
                }
            }
            Event::UserEvent(UserEvent::Line(Incoming::Menu { state: s, tooltip, items })) => {
                let Some(t) = &tray else { return };
                if s != state {
                    state = s;
                    let _ = t.set_icon(icon(s));
                }
                let _ = t.set_tooltip(Some(protocol::tooltip(&tooltip)));
                // The menu comes every few seconds; it is redrawn only when it changed.
                let next = protocol::entries(&items);
                if next != drawn {
                    t.set_menu(Some(Box::new(build_menu(&next))));
                    clickable = protocol::clickable_ids(&next).into_iter().collect();
                    drawn = next;
                }
            }
            Event::UserEvent(UserEvent::Line(Incoming::Balloon { title, text })) => notify(title, text),
            Event::UserEvent(UserEvent::Line(Incoming::Exit)) => {
                tray = None;
                *flow = ControlFlow::Exit;
            }
            Event::UserEvent(UserEvent::Menu(e)) => {
                // Only ids of the menu now drawn go back (a stale or label item never becomes a command).
                if clickable.contains(e.id.as_ref())
                    && let Some(l) = protocol::click_line(e.id.as_ref())
                {
                    emit(&l);
                }
            }
            Event::UserEvent(UserEvent::Tray(TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. })) => {
                emit(&format!("click:{}", protocol::STATUS_ID));
            }
            Event::UserEvent(UserEvent::Hotkey(e)) if e.id == hotkey.id() && e.state == HotKeyState::Pressed => {
                emit(&format!("click:{}", protocol::QUICK_CHAT_ID));
            }
            _ => {}
        }
    });
}
