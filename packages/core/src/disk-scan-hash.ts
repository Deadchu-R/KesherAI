/**
 * The SHA-256 of the fast disk scanner this build ships. Empty in the repository: the release build writes it
 * (.github/workflows/release.yml) before compiling. While it is empty, the permission to scan without a Windows
 * prompt cannot be given (disk-task.ts).
 */
export const DISK_SCAN_SHA256: string = "";
