import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

if (process.platform === "darwin") {
  execFileSync("xcrun", [
    "clang", "-arch", "arm64", "-arch", "x86_64", "-mmacosx-version-min=12.0",
    "-fobjc-arc", "-bundle", "-undefined", "dynamic_lookup", "-framework", "AppKit",
    "window-glass.m", "-o", "window-glass.node",
  ], { cwd: fileURLToPath(new URL(".", import.meta.url)), stdio: "inherit" });
}
