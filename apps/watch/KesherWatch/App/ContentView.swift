import SwiftUI

/// Root tab view for the three MVP screens.
struct ContentView: View {
    @EnvironmentObject var store: WatchStore

    var body: some View {
        TabView {
            QueueApprovalsView()
                .tabItem {
                    Label("Queue", systemImage: "list.bullet")
                }

            VoicePromptView()
                .tabItem {
                    Label("Voice", systemImage: "mic.fill")
                }

            PinnedActionsView()
                .tabItem {
                    Label("Pinned", systemImage: "pin.fill")
                }
        }
        .onAppear {
            store.loadPendingTaps()
        }
    }
}