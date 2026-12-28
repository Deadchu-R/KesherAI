/**
 * SymPy for the equations `calculate` cannot solve itself: an optional download (its own Python through uv, and two
 * pure-Python wheels checked by hash), made only when the user presses Install. Python runs one fixed script of ours;
 * the equations go to it as the data tree of sympy-parse.ts, never as code, and nothing calls eval or sympify.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Runtimes } from "./runtimes.js";
import type { MathProblem } from "./sympy-parse.js";

/** The only packages installed: these exact files (PyPI's SHA-256). */
export const SYMPY_REQUIREMENTS = `sympy==1.14.0 --hash=sha256:e091cc3e99d2141a0ba2847328f5479b05d94a6635cb96148ccb3f34671bd8f5
mpmath==1.3.0 --hash=sha256:a0b2b9fe80bbcd81a6647ff13108738cfb482d481d826cc0e02f5b35e5c88d2c
`;

/** The fixed program: a problem as JSON on stdin, the solutions as JSON on stdout. */
export const SOLVER_SCRIPT = `import json, sys
try:
    import resource
    resource.setrlimit(resource.RLIMIT_AS, (1 << 30, 1 << 30))
except Exception:
    pass
import sympy as sp

FUNCTIONS = {"sqrt": sp.sqrt, "abs": sp.Abs, "sin": sp.sin, "cos": sp.cos, "tan": sp.tan, "asin": sp.asin,
             "acos": sp.acos, "atan": sp.atan, "exp": sp.exp, "ln": sp.log}

def build(node):
    kind = node[0]
    if kind == "n":
        return sp.Integer(int(node[1]))
    if kind == "s":
        return sp.Symbol(node[1])
    if kind == "pi":
        return sp.pi
    if kind == "+":
        return sp.Add(build(node[1]), build(node[2]))
    if kind == "*":
        return sp.Mul(build(node[1]), build(node[2]))
    if kind == "^":
        return sp.Pow(build(node[1]), build(node[2]))
    return FUNCTIONS[node[1]](build(node[2]))

def shown(value):
    out = {"exact": str(value)}
    if not value.free_symbols and not value.is_Rational:
        out["approx"] = str(value.evalf(15))
    return out

def answer(problem):
    equations = [build(e) for e in problem["equations"]]
    if any(e.has(sp.zoo, sp.nan, sp.oo) for e in equations):
        return {"error": "Division by zero."}
    if all(e == 0 for e in equations):
        return {"all": True}
    found = sp.solve(equations, [sp.Symbol(u) for u in problem["unknowns"]], dict=True)
    return {"solutions": [{str(k): shown(v) for k, v in s.items()} for s in found[:20]]}

try:
    out = answer(json.load(sys.stdin))
except NotImplementedError:
    out = {"error": "SymPy has no exact method for this equation."}
except Exception as e:
    out = {"error": "SymPy could not solve it (" + type(e).__name__ + ")."}
print(json.dumps(out))
`;

/** What the script prints. */
export interface SympyAnswer {
  error?: string;
  all?: boolean;
  solutions?: Array<Record<string, { exact: string; approx?: string }>>;
}

/** Runs a program with text on its stdin; resolves with its stdout. */
export type RunProgram = (cmd: string, args: string[], o: { input?: string; env?: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal }) => Promise<string>;

const runProgram: RunProgram = (cmd, args, o) =>
  new Promise((ok, fail) => {
    const child = execFile(cmd, args, { env: o.env, timeout: o.timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true, killSignal: "SIGKILL", ...(o.signal ? { signal: o.signal } : {}) }, (err, stdout, stderr) => {
      if (!err) return ok(stdout);
      if (err.killed || err.name === "AbortError") return fail(new Error("It took too long and was stopped."));
      fail(new Error(String(stderr).trim().slice(-500) || err.message));
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(o.input ?? "");
  });

/**
 * @param runtimes - The app's downloaded programs.
 * @returns The path to uv, installing it first when needed.
 */
export async function uvFrom(runtimes: Runtimes): Promise<string> {
  await runtimes.install("uv");
  const exe = process.platform === "win32" ? "uv.exe" : "uv";
  const dir = (await runtimes.paths()).find((p) => existsSync(join(p, exe)));
  if (!dir) throw new Error("uv was not found after installing it.");
  return join(dir, exe);
}

/** Installs SymPy once and solves with it. */
export class Sympy {
  private installing?: Promise<void>;

  /**
   * @param dir - engines/sympy.
   * @param uv - The path to uv (installs it if needed); only {@link install} asks for it.
   * @param run - Runs a program (tests give a fake).
   */
  constructor(
    private readonly dir: string,
    private readonly uv: () => Promise<string>,
    private readonly run: RunProgram = runProgram,
  ) {}

  private get python(): string {
    return join(this.dir, "venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  }

  /** @returns Whether the download finished. */
  installed(): boolean {
    return existsSync(join(this.dir, "ready")) && existsSync(this.python);
  }

  /** @returns Whether it is downloading now. */
  busy(): boolean {
    return !!this.installing;
  }

  /** Downloads Python 3.12, SymPy and mpmath into the folder. */
  install(): Promise<void> {
    this.installing ??= (async () => {
      const uv = await this.uv();
      await rm(join(this.dir, "ready"), { force: true });
      await mkdir(this.dir, { recursive: true });
      const env = { ...process.env, UV_PYTHON_INSTALL_DIR: join(this.dir, "python"), UV_CACHE_DIR: join(this.dir, "uv-cache") };
      const o = { env, timeoutMs: 10 * 60_000 };
      const requirements = join(this.dir, "requirements.txt");
      await writeFile(requirements, SYMPY_REQUIREMENTS);
      if (!existsSync(this.python)) await this.run(uv, ["venv", "--python", "3.12", join(this.dir, "venv")], o);
      await this.run(uv, ["pip", "install", "--python", this.python, "--require-hashes", "--only-binary", ":all:", "-r", requirements], o);
      await writeFile(join(this.dir, "ready"), "");
    })().finally(() => (this.installing = undefined));
    return this.installing;
  }

  /**
   * @param problem - From `parseProblem`.
   * @param signal - Stops the program.
   * @returns What SymPy found.
   */
  async solve(problem: MathProblem, signal?: AbortSignal): Promise<SympyAnswer> {
    // -I: no environment variables, user packages or current folder on Python's path. The keys stay out too.
    const env = process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {};
    const out = await this.run(this.python, ["-I", "-c", SOLVER_SCRIPT], { input: JSON.stringify(problem), env, timeoutMs: 30_000, ...(signal ? { signal } : {}) });
    return JSON.parse(out) as SympyAnswer;
  }
}
