import UIKit
import UniformTypeIdentifiers

final class ShareViewController: UIViewController {
    private struct Entry: Encodable {
        var id: String
        var createdAt: Date
        var urls: [String] = []
        var text: [String] = []
        var images: [Image] = []
    }

    private struct Image: Encodable {
        var filename: String
        var contentType: String
        var size: Int
    }

    private static let maxAttachments = 10
    nonisolated private static let maxTextBytes = 64 * 1024
    private static let maxImageBytes = 50 * 1024 * 1024
    private var started = false
    private var finished = false
    private var deadline: DispatchTime = .now()
    private var progress: Progress?
    private var staging: URL?
    private var entry = Entry(id: UUID().uuidString, createdAt: Date())

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !started else { return }
        started = true
        deadline = .now() + 20
        DispatchQueue.main.asyncAfter(deadline: deadline) { [weak self] in
            self?.finish(CocoaError(.userCancelled))
        }

        guard let group = Bundle.main.object(forInfoDictionaryKey: "KesherAppGroup") as? String,
              let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else {
            finish(CocoaError(.fileNoSuchFile))
            return
        }
        let directory = container.appendingPathComponent("ShareQueue", isDirectory: true)
        let temporary = directory.appendingPathComponent(".\(entry.id)", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
            staging = temporary
        } catch {
            finish(error)
            return
        }

        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        let providers = items.lazy.flatMap { $0.attachments ?? [] }
        for item in items.prefix(Self.maxAttachments) {
            if let text = item.attributedContentText?.string, text.utf8.count <= Self.maxTextBytes {
                addText(text)
            }
        }
        receive(Array(providers.prefix(Self.maxAttachments))[...], in: temporary, at: 0)
    }

    private func receive(_ providers: ArraySlice<NSItemProvider>, in temporary: URL, at index: Int) {
        guard !finished else { return }
        guard .now() < deadline else {
            finish(CocoaError(.userCancelled))
            return
        }
        guard let provider = providers.first else {
            publish(temporary)
            return
        }
        let next = providers.dropFirst()
        if provider.registeredTypeIdentifiers.contains(UTType.url.identifier) {
            progress = provider.loadObject(ofClass: NSURL.self) { [weak self] item, _ in
                let url = item as? URL
                DispatchQueue.main.async {
                    guard let self, !self.finished else { return }
                    if let url, let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
                       url.host != nil, url.absoluteString.utf8.count <= Self.maxTextBytes,
                       !self.entry.urls.contains(url.absoluteString) {
                        self.entry.urls.append(url.absoluteString)
                    }
                    self.receive(next, in: temporary, at: index + 1)
                }
            }
        } else if let type = provider.registeredTypeIdentifiers.lazy.compactMap({ UTType($0) })
            .first(where: { $0.conforms(to: .image) }) {
            let filename = "image-\(index).\(type.preferredFilenameExtension ?? "img")"
            let target = temporary.appendingPathComponent(filename)
            let remaining = Self.maxImageBytes - entry.images.reduce(0) { $0 + $1.size }
            let cutoff = deadline
            progress = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { [weak self] source, _ in
                // The provider's temporary file is valid only during this callback.
                let size = source.flatMap { try? Self.copyImage($0, to: target, limit: remaining, deadline: cutoff) }
                DispatchQueue.main.async {
                    guard let self, !self.finished else { return }
                    if let size {
                        self.entry.images.append(Image(filename: filename, contentType: type.identifier, size: size))
                    }
                    self.receive(next, in: temporary, at: index + 1)
                }
            }
        } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
            progress = provider.loadFileRepresentation(forTypeIdentifier: UTType.plainText.identifier) { [weak self] source, _ in
                let value = source.flatMap { try? Self.readText($0) }
                DispatchQueue.main.async {
                    guard let self, !self.finished else { return }
                    if let value { self.addText(value) }
                    self.receive(next, in: temporary, at: index + 1)
                }
            }
        } else {
            receive(next, in: temporary, at: index + 1)
        }
    }

    private func addText(_ text: String) {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !value.isEmpty, !entry.text.contains(value) {
            entry.text.append(value)
        }
    }

    nonisolated private static func readText(_ source: URL) throws -> String? {
        let input = try FileHandle(forReadingFrom: source)
        defer { try? input.close() }
        guard let data = try input.read(upToCount: maxTextBytes + 1), data.count <= maxTextBytes else { return nil }
        return String(data: data, encoding: .utf8)
    }

    nonisolated private static func copyImage(_ source: URL, to target: URL, limit: Int, deadline: DispatchTime) throws -> Int {
        let size = try source.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard size <= limit, limit > 0, .now() < deadline else { throw CocoaError(.fileReadTooLarge) }
        let input = try FileHandle(forReadingFrom: source)
        defer { try? input.close() }
        guard FileManager.default.createFile(atPath: target.path, contents: nil) else {
            throw CocoaError(.fileWriteUnknown)
        }
        var copied = false
        defer { if !copied { try? FileManager.default.removeItem(at: target) } }
        let output = try FileHandle(forWritingTo: target)
        defer { try? output.close() }
        var total = 0
        while .now() < deadline {
            guard let data = try input.read(upToCount: 64 * 1024), !data.isEmpty else {
                guard total > 0 else { throw CocoaError(.fileReadCorruptFile) }
                try output.close()
                copied = true
                return total
            }
            total += data.count
            guard total <= limit else { throw CocoaError(.fileReadTooLarge) }
            try output.write(contentsOf: data)
        }
        throw CocoaError(.userCancelled)
    }

    private func publish(_ temporary: URL) {
        guard !entry.urls.isEmpty || !entry.text.isEmpty || !entry.images.isEmpty else {
            finish(CocoaError(.fileReadUnsupportedScheme))
            return
        }
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        do {
            let data = try encoder.encode(entry)
            try data.write(to: temporary.appendingPathComponent("share.json"), options: .atomic)
            guard .now() < deadline else { throw CocoaError(.userCancelled) }
            let target = temporary.deletingLastPathComponent().appendingPathComponent(entry.id, isDirectory: true)
            try FileManager.default.moveItem(at: temporary, to: target)
            staging = nil
            finish(nil)
        } catch {
            finish(error)
        }
    }

    private func finish(_ error: Error?) {
        guard !finished else { return }
        finished = true
        if let error {
            progress?.cancel()
            if let staging { try? FileManager.default.removeItem(at: staging) }
            extensionContext?.cancelRequest(withError: error)
        } else {
            extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
        }
        progress = nil
    }
}
