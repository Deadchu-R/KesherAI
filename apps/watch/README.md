# KesherAI Apple Watch App (MVP)

Standalone watchOS SwiftUI app with three screens:

- **Queue & Approvals** – active tasks/approvals list with pending-tap state
- **Voice & Prompt** – mic button + transcript preview + text fallback, Digital Crown scroll
- **Pinned Actions** – six desktop-synced shortcuts in a two-column grid

## Persistence

`WatchStore` uses `UserDefaults` to persist:

- `pendingTaps`: `Set<String>` of tapped item ids that survive relaunch
- `pinnedShortcuts`: `[PinnedShortcut]` synced from desktop (seeded with six defaults)

## Structure

```
apps/watch/KesherWatch/
├── Info.plist
├── App/
│   ├── KesherWatchApp.swift
│   └── ContentView.swift
├── Models/
│   ├── QueueItem.swift
│   ├── PinnedShortcut.swift
│   └── WatchStore.swift
└── Screens/
    ├── QueueApprovalsView.swift
    ├── VoicePromptView.swift
    └── PinnedActionsView.swift
```

## Build

Open `apps/watch` as an Xcode project (or add these files to an existing watchOS target).
Deployment target: watchOS 10+. No external dependencies.