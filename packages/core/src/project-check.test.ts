import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { allowDetected, detectProjectChecks } from "./project-check.js";
import { checkParts, INBOX_DEFAULTS } from "./task-inbox.js";

function detect(files: Record<string, string>, platform: NodeJS.Platform = "linux"): string[] {
  const dir = mkdtempSync(join(tmpdir(), "project-check-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    return detectProjectChecks(dir, platform);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const PYTEST = "python3 -B -m pytest -p no:cacheprovider";

test("detectProjectChecks: a Python project with pytest", () => {
  const signs: Array<Record<string, string>> = [
    { "pytest.ini": "" },
    { "tests/conftest.py": "" },
    { "pyproject.toml": "[tool.pytest.ini_options]\n" },
    { "pyproject.toml": '[project]\ndependencies = ["pytest>=8"]\n' },
    { "requirements-dev.txt": "pytest==8.0\n" },
  ];
  for (const files of signs) assert.deepEqual(detect(files), [PYTEST], Object.keys(files)[0]);
  assert.deepEqual(detect({ "pytest.ini": "" }, "win32"), ["python -B -m pytest -p no:cacheprovider"]);
  assert.deepEqual(detect({ "requirements.txt": "pytest-cov\nrequests\n" }), []);
});

test("detectProjectChecks: package.json scripts, cargo and go", () => {
  const pkg = JSON.stringify({ scripts: { test: "x", lint: "y", typecheck: "z", build: "b" } });
  assert.deepEqual(detect({ "package.json": pkg, "pnpm-lock.yaml": "" }), ["pnpm -s typecheck", "pnpm -s lint", "pnpm -s test"]);
  assert.deepEqual(detect({ "package.json": JSON.stringify({ scripts: { check: "a", test: "b" } }) }), ["npm run -s check"]);
  assert.deepEqual(detect({ "package.json": JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) }), []);
  assert.deepEqual(detect({ "package.json": "not json", "Cargo.toml": "", "go.mod": "" }), ["cargo test", "go test ./..."]);
  assert.deepEqual(detectProjectChecks(undefined), []);
});

test("allowDetected: only a part that is exactly a detected command runs outside the command list", () => {
  const parts = checkParts(`${PYTEST} && ${PYTEST} --co && curl x`, INBOX_DEFAULTS.commands);
  const out = allowDetected(parts, [PYTEST]);
  assert.deepEqual(out.run, [PYTEST.split(" ")]);
  assert.deepEqual(out.refused, [`${PYTEST} --co`, "curl x"]);
});
