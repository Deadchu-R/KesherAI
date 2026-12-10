import Foundation

/// A desktop-synced pinned shortcut.
struct PinnedShortcut: Identifiable, Codable, Hashable {
    let id: String
    let title: String
    let icon: String
}