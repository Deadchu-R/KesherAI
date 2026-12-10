import SwiftUI

/// Active Queue & Approvals screen with Digital Crown scroll.
struct QueueApprovalsView: View {
    @EnvironmentObject var store: WatchStore

    var body: some View {
        NavigationStack {
            List {
                if store.queueItems.isEmpty {
                    ContentUnavailableView("No pending items", systemImage: "checkmark.seal")
                } else {
                    ForEach(store.queueItems) { item in
                        Button {
                            store.recordPendingTap(id: item.id)
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack {
                                    Image(systemName: iconName(for: item.kind))
                                        .foregroundStyle(color(for: item.kind))
                                    Text(item.title)
                                        .font(.headline)
                                        .lineLimit(2)
                                }
                                Text(item.kind.rawValue.capitalized)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                if store.pendingTapIds.contains(item.id) {
                                    Text("Pending tap")
                                        .font(.caption2)
                                        .foregroundStyle(.orange)
                                }
                            }
                            .padding(.vertical, 2)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .navigationTitle("Queue")
        }
    }

    private func iconName(for kind: QueueItem.Kind) -> String {
        switch kind {
        case .approval: return "person.badge.shield.checkmark"
        case .task: return "hammer.fill"
        case .review: return "doc.text.magnifyingglass"
        }
    }

    private func color(for kind: QueueItem.Kind) -> Color {
        switch kind {
        case .approval: return .orange
        case .task: return .blue
        case .review: return .green
        }
    }
}