# KesherAI Share Extension

Open `KesherShare.xcodeproj` in Xcode 15 or later. The project contains the Share Extension and a small iOS 15+ host that displays how many shares have been saved. For a physical device, select a signing team for both targets and provision both with the same App Group. The defaults in `Share.xcconfig` are `dev.kesherai.app` and `group.dev.kesherai.app`. Set `KESHER_BUNDLE_ID` and `KESHER_APP_GROUP` to identifiers available to your signing team when needed.

The extension accepts HTTP(S) links, text, and images. Each completed share is in `ShareQueue/<uuid>/` in the App Group container. Its `share.json` contains `id`, `createdAt` (ISO 8601), `urls`, `text`, and `images` with relative filenames, type identifiers, and byte counts. Read only visible entry directories. The extension stages files in a hidden directory and renames it after writing the manifest so the host cannot see an incomplete share.

## Device check

1. Install and open the `KesherAI` host. Share a post link from a social app, then a screenshot from Photos. Enable KesherAI under More in the share sheet if needed.
2. Check that the sheet dismisses after each share and the host count increases by two. Inspect the App Group container in the debugger and confirm separate entries for the link and screenshot. Check that the screenshot bytes are readable from the filename in the manifest.
3. Profile the extension with Instruments while sharing a large screenshot and several images. Monitor peak physical memory and elapsed time against the 120 MB and 30 second targets. The extension streams images in 64 KiB chunks, considers up to ten attachments, caps total image bytes per share at 50 MiB, and cancels a share if it has not published after 20 seconds.
4. On Android, share a social link and a screenshot into KesherAI. Confirm that the receiver closes and the existing chat flow receives the text or attachment. Repeat with an app that places the screenshot URI in `ClipData`.
