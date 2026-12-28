// Writes disk-scan/kesher-disk-scan.exe.sha256 (SHA-256 of the helper) so the app can pin it at run time.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const exe = join(dirname(fileURLToPath(import.meta.url)), "..", "disk-scan", "kesher-disk-scan.exe");
if (!existsSync(exe)) {
  console.log("hash-disk-scan: no helper in disk-scan, nothing to record");
} else {
  writeFileSync(exe + ".sha256", createHash("sha256").update(readFileSync(exe)).digest("hex") + "\n");
  console.log("hash-disk-scan: recorded");
}
