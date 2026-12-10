import Foundation

/// A task or approval waiting in the active queue.
struct QueueItem: Identifiable, Codable, Hashable {
    let id: String
    let title: String
    let kind: Kind
    let createdAt: Date

    enum Kind: String, Codable {
        case approval
        case task
        case review
    }
}