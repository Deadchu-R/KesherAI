The fast disk scanner (kesher-disk-scan.exe, tools/kesher-disk-scan) is built here by the release workflow on Windows.
Beside it the workflow records kesher-disk-scan.exe.sha256 (SHA-256, hex). The app checks it before the UAC prompt, and the
elevated step checks the copy it makes in Program Files; without a matching hash the helper is not run.
Without it the disk manager uses its folder walker.
