import Foundation
import WatchConnectivity

/// Phone <-> Apple Watch sync over `WatchConnectivity` (r-20261205-136). Same envelope as Android's DataClient
/// (packages/shared/src/watch-sync.ts): `{v: 1, kind: "chats"|"chat"|"note", ...}` as one JSON string under the key
/// `json`. The latest chat list/chat goes through `updateApplicationContext` (only the newest state matters); a watch
/// voice note (transcript text, no audio) goes through `transferUserInfo`, which queues until the phone is reachable.
/// The `kw_`/`kd_` keys never travel: `accept` refuses a payload that holds one (each device keeps its own in Keychain).
/// Same file is compiled into both the iPhone and the watch targets.
final class PhoneWatchBridge: NSObject, WCSessionDelegate {
    static let shared = PhoneWatchBridge()
    static let maxBytes = 60 * 1024
    private static let kinds: Set<String> = ["chats", "chat", "note"]
    private static let secret = try! NSRegularExpression(pattern: "\\bk[wd]_[A-Za-z0-9]")

    /// Called on the main queue with each valid envelope received from the other device.
    var onReceive: ((_ kind: String, _ json: String) -> Void)?

    func start() {
        guard WCSession.isSupported() else { return }
        let s = WCSession.default
        s.delegate = self
        s.activate()
    }

    /// The kind of a valid envelope, or nil when it is oversize, holds a key, or is malformed.
    static func accept(_ json: String) -> String? {
        let range = NSRange(json.startIndex..., in: json)
        guard json.utf8.count <= maxBytes, secret.firstMatch(in: json, range: range) == nil,
              let data = json.data(using: .utf8),
              let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              (o["v"] as? Int) == 1, let kind = o["kind"] as? String, kinds.contains(kind) else { return nil }
        return kind
    }

    /// Phone -> watch: the newest chat list or chat. Returns false when refused or the watch is not paired.
    @discardableResult
    func publish(_ json: String) -> Bool {
        guard WCSession.isSupported(), Self.accept(json) != nil else { return false }
        let s = WCSession.default
        guard s.activationState == .activated else { return false }
        #if os(iOS)
        guard s.isPaired, s.isWatchAppInstalled else { return false }
        #endif
        do { try s.updateApplicationContext(["json": json, "stamp": Date().timeIntervalSince1970]) } catch { return false }
        return true
    }

    /// Watch -> phone: a voice note, queued by the system until delivered.
    @discardableResult
    func queueNote(_ json: String) -> Bool {
        guard WCSession.isSupported(), Self.accept(json) == "note" else { return false }
        WCSession.default.transferUserInfo(["json": json])
        return true
    }

    private func deliver(_ dict: [String: Any]) {
        guard let json = dict["json"] as? String, let kind = Self.accept(json) else { return }
        DispatchQueue.main.async { self.onReceive?(kind, json) }
    }

    func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
        // A context that arrived before activation finished is still readable.
        if state == .activated { deliver(session.receivedApplicationContext) }
    }
    func session(_ session: WCSession, didReceiveApplicationContext context: [String: Any]) { deliver(context) }
    func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) { deliver(userInfo) }

    #if os(iOS)
    func sessionDidBecomeInactive(_ session: WCSession) {}
    func sessionDidDeactivate(_ session: WCSession) { session.activate() }
    #endif
}
