import Foundation
import WatchConnectivity

/// One thread in the phone's projection (packages/core/src/watch-threads.ts): title and time only, at most 20.
struct WatchThread: Codable, Equatable {
    let id: String
    let title: String
    let at: String
    let busy: Bool
}

/// The projection the phone sends: `rev` changes only when the threads do.
struct WatchThreadsProjection: Codable, Equatable {
    static let maxThreads = 20
    let v: Int
    let rev: String
    let threads: [WatchThread]
}

/// Phone side: pushes the latest projection with `updateApplicationContext` (one item replaces the last).
final class PhoneThreadSync: NSObject, WCSessionDelegate {
    static let contextKey = "kesher.threads"
    private var lastRev = ""

    func start() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    /// Sends the projection unless the watch already has this revision.
    func push(_ p: WatchThreadsProjection) {
        guard p.rev != lastRev, p.threads.count <= WatchThreadsProjection.maxThreads,
              WCSession.default.activationState == .activated, WCSession.default.isPaired,
              let data = try? JSONEncoder().encode(p) else { return }
        do {
            try WCSession.default.updateApplicationContext([Self.contextKey: data])
            lastRev = p.rev
        } catch {}
    }

    func session(_ s: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {}
    func sessionDidBecomeInactive(_ s: WCSession) {}
    func sessionDidDeactivate(_ s: WCSession) { s.activate() }
}

/// Watch side: keeps the latest projection received from the phone.
final class WatchThreadStore: NSObject, WCSessionDelegate {
    private(set) var threads: [WatchThread] = []

    func start() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func session(_ s: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {}

    func session(_ s: WCSession, didReceiveApplicationContext ctx: [String: Any]) {
        guard let data = ctx[PhoneThreadSync.contextKey] as? Data,
              let p = try? JSONDecoder().decode(WatchThreadsProjection.self, from: data), p.v == 1 else { return }
        threads = Array(p.threads.prefix(WatchThreadsProjection.maxThreads))
    }
}
