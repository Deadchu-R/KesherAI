import SwiftUI

/// Six desktop-synced pinned shortcuts with tap persistence.
struct PinnedActionsView: View {
    @EnvironmentObject var store: WatchStore

    private let columns = [
        GridItem(.flexible(), spacing: 12),
        GridItem(.flexible(), spacing: 12)
    ]

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVGrid(columns: columns, spacing: 16) {
                    ForEach(store.pinnedShortcuts) { shortcut in
                        Button {
                            store.recordPendingTap(id: shortcut.id)
                        } label: {
                            VStack(spacing: 8) {
                                ZStack {
                                    Circle()
                                        .fill(Color.white.opacity(0.1))
                                        .frame(width: 48, height: 48)
                                    Image(systemName: shortcut.icon)
                                        .font(.title3)
                                        .foregroundStyle(.white)
                                }
                                Text(shortcut.title)
                                    .font(.caption2)
                                    .foregroundStyle(.white)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.8)
                                if store.pendingTapIds.contains(shortcut.id) {
                                    Text("Pending")
                                        .font(.system(size: 9, weight: .medium))
                                        .foregroundStyle(.orange)
                                }
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 10)
                            .background(
                                RoundedRectangle(cornerRadius: 16)
                                    .fill(Color.white.opacity(0.06))
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(shortcut.title)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.top, 8)
            }
            .navigationTitle("Pinned")
        }
    }
}