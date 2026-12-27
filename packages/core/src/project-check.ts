/**
 * The project's own test/check command, for the check KesherAI runs after a code task when `taskInbox.baseCheck` is
 * unset. The project's files only choose among the commands written here: nothing read from them goes into a command.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** The package.json scripts that check a project, in the order they run. */
const SCRIPTS = ["typecheck", "lint", "test"] as const;
/** The biggest manifest read. */
const MAX_BYTES = 512 * 1024;

/** A small file's text; empty when it is missing, too big or unreadable. */
function read(dir: string, name: string): string {
  try {
    const file = join(dir, name);
    return statSync(file).size > MAX_BYTES ? "" : readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function nodeChecks(dir: string): string[] {
  let scripts: Record<string, unknown> | undefined;
  try {
    scripts = (JSON.parse(read(dir, "package.json")) as { scripts?: Record<string, unknown> }).scripts;
  } catch {
    return [];
  }
  const has = (name: string): boolean => {
    const s = scripts?.[name];
    // `npm init` writes a test script that only fails.
    return typeof s === "string" && !s.includes("no test specified");
  };
  const run = existsSync(join(dir, "pnpm-lock.yaml")) ? "pnpm -s" : existsSync(join(dir, "yarn.lock")) ? "yarn run" : existsSync(join(dir, "bun.lockb")) || existsSync(join(dir, "bun.lock")) ? "bun run" : "npm run -s";
  // A "check" script is the project's own list of checks.
  return (has("check") ? ["check"] : SCRIPTS.filter(has)).map((name) => `${run} ${name}`);
}

function usesPytest(dir: string): boolean {
  if (["pytest.ini", "conftest.py", "tests/conftest.py"].some((f) => existsSync(join(dir, f)))) return true;
  return (
    /\[tool\.pytest|["']pytest(?=["'<>=~![; ])|^pytest\s*=/m.test(read(dir, "pyproject.toml")) ||
    read(dir, "setup.cfg").includes("[tool:pytest]") ||
    read(dir, "tox.ini").includes("[pytest]") ||
    ["requirements.txt", "requirements-dev.txt", "dev-requirements.txt"].some((f) => /^pytest(?![\w-])/im.test(read(dir, f)))
  );
}

/**
 * The commands that check a project: its package.json scripts, `cargo test`, `go test` and pytest.
 *
 * @param dir - The project folder; unset when none is picked.
 * @param platform - The system (process.platform): Python is `python` on Windows, `python3` elsewhere.
 * @returns The commands; empty when the project shows none.
 */
export function detectProjectChecks(dir: string | undefined, platform: NodeJS.Platform = process.platform): string[] {
  if (!dir) return [];
  const out = nodeChecks(dir);
  if (existsSync(join(dir, "Cargo.toml"))) out.push("cargo test");
  if (existsSync(join(dir, "go.mod"))) out.push("go test ./...");
  // No bytecode or pytest cache: the check leaves no files in the task's folder.
  if (usesPytest(dir)) out.push(`${platform === "win32" ? "python" : "python3"} -B -m pytest -p no:cacheprovider`);
  return out;
}

/**
 * Lets the detected commands run although they are not on the user's command list: only a refused part that is exactly
 * one of them.
 *
 * @param parts - The check as split by `checkParts`.
 * @param detected - The commands from {@link detectProjectChecks}.
 * @returns The parts to run and the parts still refused.
 */
export function allowDetected<T extends { run: string[][]; refused: string[] }>(parts: T, detected: readonly string[]): T {
  const extra = parts.refused.filter((r) => detected.includes(r));
  return { ...parts, run: [...parts.run, ...extra.map((r) => r.split(" "))], refused: parts.refused.filter((r) => !detected.includes(r)) };
}
