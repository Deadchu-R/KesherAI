import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    private let status = UILabel()

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let screen = UIViewController()
        screen.view.backgroundColor = .systemBackground
        status.translatesAutoresizingMaskIntoConstraints = false
        screen.view.addSubview(status)
        NSLayoutConstraint.activate([
            status.centerXAnchor.constraint(equalTo: screen.view.centerXAnchor),
            status.centerYAnchor.constraint(equalTo: screen.view.centerYAnchor),
        ])
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.rootViewController = screen
        window.makeKeyAndVisible()
        self.window = window
        return true
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "KesherAppGroup") as? String,
              let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else {
            status.text = "App Group unavailable"
            return
        }
        let directory = container.appendingPathComponent("ShareQueue", isDirectory: true)
        let entries = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil, options: .skipsHiddenFiles)
        let count = entries?.filter { FileManager.default.fileExists(atPath: $0.appendingPathComponent("share.json").path) }.count ?? 0
        status.text = "Saved shares: \(count)"
    }
}
