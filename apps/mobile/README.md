# KesherAI Mobile (React Native)

Native mobile app for KesherAI. NOTE (worktree rule): no network / no package installs in the
worktree, so dependencies are declared in `package.json` but not installed yet. Run
`pnpm install && npx react-native init`-equivalent scaffolding is pre-created here; install deps
from a machine with network access, then `pnpm start`.

## Features (skeleton in `src/`)
- **Push approvals** (`src/push/PushApprovals.tsx`): shows KesherAI approval prompts delivered as
  push notifications (react-native-push-notification) and answers them back to the desktop.
- **Live diffs** (`src/diffs/DiffStream.tsx`): streams diffs from the desktop core over the same
  pairing connection used by the Android WebView app (`apps/android`).
- **File/photo upload** (`src/upload/FileUpload.tsx`): sends files/photos to desktop workspaces.
- **Local dictation** (`src/dictate/WhisperDictation.tsx`): on-device whisper.cpp transcription,
  same behaviour as the phone's speech plugin (`apps/android/plugins/speech`).

## Connection
Same pairing model as the existing Android app: paste the connection link from
Settings → Phone on the desktop; the base URL and token live in the app's settings store.
