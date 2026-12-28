/**
 * No console window may flash on Windows. KesherAI's processes have no console of their own, so Node's default
 * (`windowsHide: false`) opens a visible one for every console program started. This reads the sources and fails on a
 * start that does not say which it wants.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Programs that do not exist on Windows: their calls need no option. */
const NOT_WINDOWS = new Set(["ps", "open", "osascript", "xdg-open", "pmset", "xset", "xprop", "mount", "lsof", "cliclick", "sips", "screencapture", "sh", "bash", "/bin/sh", "flatpak", "dpkg-query", "pkexec", "gio", "say", "espeak-ng", "lspci", "noctalia", "unzip", "sysctl"]);

/** Files that may say `windowsHide: false`: they open a program whose window the person is meant to see. */
const VISIBLE = new Set([
  "apps/desktop/src/main.ts", // the installer and the "update did not finish" message
  "packages/companion/src/platform.ts", // KesherAI itself, Edge, Explorer
  "packages/core/src/godot-tools.ts",
  "packages/core/src/ide.ts",
  "packages/core/src/night-build-runners.ts",
  "packages/core/src/open-in-app.ts",
  "packages/core/src/plugins.ts", // a plugin's own program that keeps running
  "packages/core/src/routes/godot.ts",
  "packages/core/src/routes/unreal.ts",
  "packages/core/src/storage.ts", // a program's own uninstaller
  "packages/core/src/unreal-install.ts",
  "packages/core/src/unreal-tools.ts",
]);

/**
 * Files that start a `detached` process hidden. On Windows `detached` means no console at all (windowsHide cannot give
 * it one), so a console program the child starts opens a visible window: add a file only after checking the child.
 */
const DETACHED = new Set([
  "apps/desktop/src/kesherd-background.ts", // kesherd, which starts itself again with a hidden console (kesherd main.rs)
  "apps/desktop/src/main.ts", // wscript (a GUI program)
  "apps/desktop/src/worker.ts", // the app itself
  "packages/companion/src/claude-cli.ts", // detached off Windows only
  "packages/core/src/jobs.ts", // Windows: only when PowerShell cannot start the job with a hidden console (WIN_LAUNCH)
  "packages/core/src/open-in-app.ts", // Explorer and editors
  "packages/core/src/routes/storage.ts", // `start <url>`
  "packages/core/src/tunnel.ts", // cloudflared starts nothing
  "packages/core/src/unity-cli.ts", // `start` opens a terminal the person asked for
  "packages/core/src/updates.ts", // scripts/update.mjs, which hides its own children
]);

const STARTERS = new Set(["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]);

/** The problems in one source file (`file` is its path from the repository's root). */
function problems(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const names = new Set<string>();
  const objects = new Map<string, ts.ObjectLiteralExpression>();
  /** Whether an expression is a start function itself (not the result of calling one). */
  const starter = (n: ts.Expression): boolean => {
    if (ts.isIdentifier(n)) return names.has(n.text);
    if (ts.isParenthesizedExpression(n)) return starter(n.expression);
    if (ts.isConditionalExpression(n)) return starter(n.whenTrue) || starter(n.whenFalse);
    if (ts.isBinaryExpression(n)) return /^(\?\?|\|\|)$/.test(n.operatorToken.getText(sf)) && (starter(n.left) || starter(n.right));
    return ts.isCallExpression(n) && n.expression.getText(sf) === "promisify" && !!n.arguments[0] && starter(n.arguments[0]);
  };
  /** Names that stand for a start function: imports, `promisify(...)` of one, and `x ?? spawn` defaults. */
  const collect = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && /^["'](node:)?child_process["']$/.test(n.moduleSpecifier.getText(sf)) && !n.importClause?.isTypeOnly) {
      const bound = n.importClause?.namedBindings;
      if (bound && ts.isNamedImports(bound)) for (const e of bound.elements) if (!e.isTypeOnly && STARTERS.has((e.propertyName ?? e.name).text)) names.add(e.name.text);
    }
    if (ts.isVariableDeclaration(n) && n.initializer) {
      if (ts.isObjectBindingPattern(n.name) && /child_process/.test(n.initializer.getText(sf))) {
        for (const e of n.name.elements) if (STARTERS.has((e.propertyName ?? e.name).getText(sf))) names.add(e.name.getText(sf));
      }
      if (ts.isIdentifier(n.name)) {
        if (ts.isObjectLiteralExpression(n.initializer)) objects.set(n.name.text, n.initializer);
        if (starter(n.initializer)) names.add(n.name.text);
      }
    }
    if (ts.isParameter(n) && n.initializer && ts.isIdentifier(n.name) && ts.isIdentifier(n.initializer) && names.has(n.initializer.text)) names.add(n.name.text);
    ts.forEachChild(n, collect);
  };
  collect(sf);

  const found: string[] = [];
  /** An option's value text in an object literal (spreads of local objects included); undefined when not said. */
  const option = (o: ts.ObjectLiteralExpression, key: string): string | undefined => {
    let value: string | undefined;
    for (const p of o.properties) {
      if (ts.isPropertyAssignment(p) && p.name.getText(sf) === key) value = p.initializer.getText(sf);
      else if (ts.isShorthandPropertyAssignment(p) && p.name.text === key) value = key;
      else if (ts.isSpreadAssignment(p) && ts.isIdentifier(p.expression)) value = objects.has(p.expression.text) ? (option(objects.get(p.expression.text)!, key) ?? value) : value;
    }
    return value;
  };
  const check = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && starter(n.expression)) {
      const where = `${file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
      const first = n.arguments[0];
      const program = first && ts.isStringLiteralLike(first) ? first.text : undefined;
      // The options come last (the program's name may be a variable too).
      const options = [...n.arguments].reverse().map((a) => (ts.isObjectLiteralExpression(a) ? a : ts.isIdentifier(a) ? objects.get(a.text) : undefined)).find((o) => o !== undefined);
      const hide = options && option(options, "windowsHide");
      const detached = options && option(options, "detached");
      if (program === undefined || !NOT_WINDOWS.has(program)) {
        if (hide === undefined) found.push(`${where}: say windowsHide (true, or false to show a window)`);
        else if (hide !== "true" && !VISIBLE.has(file)) found.push(`${where}: windowsHide: ${hide} can open a window`);
        // OWN_GROUP (agent shell.ts) is false on Windows: a process group of its own elsewhere only.
        if (hide === "true" && detached !== undefined && detached !== "false" && detached !== "OWN_GROUP" && !DETACHED.has(file)) found.push(`${where}: detached has no console on Windows; its console children flash`);
      }
    }
    ts.forEachChild(n, check);
  };
  if (names.size) check(sf);
  return found;
}

test("every program KesherAI starts says whether Windows may show its window", () => {
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "packages/*/src/*.ts", "apps/desktop/src/*.ts"], { cwd: ROOT, encoding: "utf8", windowsHide: true })
    .split("\n")
    // Tests and developer command-line tools run in a console already.
    .filter((f) => f && !/\.test\.ts$|test-kit|-audit-cli\.ts$/.test(f));
  assert.ok(files.length > 200, "the sources were found");
  assert.deepEqual(files.flatMap((f) => problems(f, readFileSync(join(ROOT, f), "utf8"))), []);
});

test("the check sees plain, promisified, injected and detached starts", () => {
  const bad = [
    'import { execFile } from "node:child_process"; execFile("nvidia-smi", [], { timeout: 1 }, () => 0);',
    'import { execFile } from "node:child_process"; const run = promisify(execFile); await run("git", ["status"]);',
    'import { execFile } from "node:child_process"; await promisify(execFile)("git", [], {});',
    'import { spawn as nodeSpawn } from "node:child_process"; (deps.spawn ?? nodeSpawn)(file, []);',
    'const { execFile } = await import("node:child_process"); execFile("reg", ["query"]);',
    'import { spawn } from "node:child_process"; spawn("cmd.exe", [], { detached: true, windowsHide: true });',
    'import { spawn } from "node:child_process"; spawn("x.exe", [], { windowsHide: false });',
  ];
  for (const source of bad) assert.equal(problems("x.ts", source).length, 1, source);
  assert.deepEqual(problems("x.ts", 'import { spawn } from "node:child_process"; const o = { windowsHide: true }; spawn("git", [], { ...o }); spawn("osascript", []);'), []);
});
