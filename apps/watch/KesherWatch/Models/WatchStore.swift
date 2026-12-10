import Foundation
import SwiftUI

/// Persisted state for pending taps and pinned shortcuts.
final class WatchStore: ObservableObject {
    static let pendingTapsKey = "pendingTaps"
    static let pinnedShortcutsKey = "pinnedShortcuts"

    @Published var queueItems: [QueueItem] = []
    @Published var pendingTapIds: Set<String> = []
    @Published var pinnedShortcuts: [PinnedShortcut] = []

    init() {
        loadPendingTaps()
        loadPinnedShortcuts()
        if pinnedShortcuts.isEmpty {
            pinnedShortcuts = Self.defaultShortcuts
            savePinnedShortcuts()
        }
    }

    // MARK: - Pending taps

    func loadPendingTaps() {
        if let data = UserDefaults.standard.data(forKey: Self.pendingTapsKey),
           let ids = try? JSONDecoder().decode(Set<String>.self, from: data) {
            pendingTapIds = ids
        }
    }

    func recordPendingTap(id: String) {
        pendingTapIds.insert(id)
        if let data = try? JSONEncoder().encode(pendingTapIds) {
            UserDefaults.standard.set(data, forKey: Self.pendingTapsKey)
        }
    }

    func clearPendingTap(id: String) {
        pendingTapIds.remove(id)
        if let data = try? JSONEncoder().encode(pendingTapIds) {
            UserDefaults.standard.set(data, forKey: Self.pendingTapsKey)
        }
    }

    // MARK: - Pinned shortcuts

    func loadPinnedShortcuts() {
        if let data = UserDefaults.standard.data(forKey: Self.pinnedShortcutsKey),
           let items = try? JSONDecoder().decode([PinnedShortcut].self, from: data) {
            pinnedShortcuts = items
        }
    }

    func savePinnedShortcuts() {
        if let data = try? JSONEncoder().encode(pinnedShortcuts) {
            UserDefaults.standard.set(data, forKey: Self.pinnedShortcutsKey)
        }
    }

    static let defaultShortcuts: [PinnedShortcut] = [
        PinnedShortcut(id: "new-chat", title: "New Chat", icon: "plus.bubble"),
        PinnedShortcut(id: "approve-all", title: "Approve All", icon: "checkmark.circle"),
        PinnedShortcut(id: "stop-run", title: "Stop Run", icon: "stop.fill"),
        PinnedShortcut(id: "voice-note", title: "Voice Note", icon: "waveform"),
        PinnedShortcut(id: "inbox", title: "Inbox", icon: "tray.full"),
        PinnedShortcut(id: "status", title: "Status", icon: "antenna.radiowaves.left.and.right"),
    ]
}