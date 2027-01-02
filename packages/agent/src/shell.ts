import { spawn, type ChildProcess } from "node:child_process";

/** Character budget for tool output the model sees. */
export const MAX_OUTPUT = 30_000;

/** Result of {@link runShell}. */
export interface ShellResult {
  output: string;
  /** Exit code, or `null` if it did not start or was stopped. */
  code: number | null;
  /** One line: exit code, timeout or start failure. */
  status: string;
}

/**
 * Lets a foreground command keep running in the background instead of being killed at its timeout, or when the user
 * presses "Run in background" (background-commands.ts implements it). Nothing is run again: the same process moves.
 */
export interface ShellDetach {
  /**
   * Takes over the still running process.
   *
   * @param child - The process (its output pipes are attached by the new owner at once, synchronously).
   * @param output - What it printed so far.
   * @returns A line for the model (id, how to read it), or undefined when it cannot be taken (limit reached): it is then stopped.
   */
  adopt(child: ChildProcess, output: string): string | undefined;
  /** Called once with a function that hands the process over right now (the "Run in background" button). */
  onReady?(handoff: () => void): void;
}

/**
 * The agent's own name in git: its commits never carry the user's name or email from the computer's git settings
 * (Roee: nothing in git may show who he is). `.invalid` is a reserved domain, so the address reaches no one and
 * belongs to no GitHub account.
 */
export const AGENT_GIT_IDENTITY = {
  GIT_AUTHOR_NAME: "KesherAI",
  GIT_AUTHOR_EMAIL: "kesherai@noreply.invalid",
  GIT_COMMITTER_NAME: "KesherAI",
  GIT_COMMITTER_EMAIL: "kesherai@noreply.invalid",
} as const;

/**
 * A project inside WSL, opened through Windows' path to it (\\wsl.localhost\Ubuntu\home\me\game or \\wsl$\…): the
 * distribution and the Linux folder, so commands run in Linux (wsl.exe), not in cmd.exe on a network path.
 *
 * @param cwd - The project folder as Windows sees it.
 * @returns The distribution and the folder inside it, or undefined for a normal folder.
 */
export function wslTarget(cwd: string): { distro: string; dir: string } | undefined {
  const m = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)(\\.*)?$/i.exec(cwd);
  if (!m) return undefined;
  return { distro: m[1]!, dir: (m[2] ?? "\\").replace(/\\/g, "/") || "/" };
}

/**
 * A project on another computer, opened through SSHFS-Win's path to it (\\sshfs.kr\user@host!22\home\me\game; the
 * `.r` forms are from the root, the others from the user's home): commands run there over Windows' own `ssh`.
 *
 * @returns The login, host, port and the folder there (absolute, or relative to home), or undefined.
 */
export function sshTarget(cwd: string): { user: string; host: string; port: number; dir: string; fromRoot: boolean } | undefined {
  const m = /^\\\\sshfs(\.k?r?)?\\([\w.-]{1,64})@([\w.-]{1,253})(?:!(\d{1,5}))?(\\.*)?$/i.exec(cwd);
  if (!m) return undefined;
  const fromRoot = /r/i.test(m[1] ?? "");
  const rest = (m[5] ?? "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  return { user: m[2]!, host: m[3]!, port: Number(m[4] ?? 22), dir: fromRoot ? `/${rest}` : rest, fromRoot };
}

/** A string as one POSIX shell word. */
export function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** The `ssh` arguments that run a command in a project's folder on another computer (never asks for a password). */
export function sshArgs(t: NonNullable<ReturnType<typeof sshTarget>>, command: string): string[] {
  const cd = t.fromRoot ? shQuote(t.dir || "/") : t.dir ? `"$HOME"/${shQuote(t.dir)}` : `"$HOME"`;
  return ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-p", String(t.port), `${t.user}@${t.host}`, `cd ${cd} && exec bash -lc ${shQuote(command)}`];
}

/**
 * Spawn option for a command that {@link killTree} must stop as a whole: elsewhere than Windows it leads its own
 * process group, which its child programs stay in (Windows walks the tree with taskkill instead).
 */
export const OWN_GROUP = process.platform !== "win32";

/** Commands leading their own group that are still running. */
const groups = new Set<ChildProcess>();

/**
 * A command in its own group no longer gets the terminal's Ctrl-C with KesherAI, so those still running are stopped
 * when KesherAI exits.
 *
 * @param child - A process just spawned with `detached: OWN_GROUP`.
 * @returns The same process.
 */
export function trackGroup<T extends ChildProcess>(child: T): T {
  if (!OWN_GROUP || !child.pid) return child;
  if (!groups.size) process.once("exit", killGroups);
  groups.add(child);
  child.once("exit", () => {
    groups.delete(child);
    if (!groups.size) process.off("exit", killGroups);
  });
  return child;
}

function killGroups(): void {
  for (const child of groups) killTree(child.pid, child);
}

/**
 * Starts a shell command (cmd on Windows, sh elsewhere; in WSL or over ssh for a project there) without waiting.
 *
 * @param command - Command line.
 * @param cwd - Working folder.
 * @param extraEnv - More variables (the project's environment).
 * @returns The child process (its output pipes are open).
 */
export function spawnShell(command: string, cwd: string, extraEnv: Record<string, string> = {}): ChildProcess {
  const env = { ...process.env, ...extraEnv, CI: "1", FORCE_COLOR: "0", ...AGENT_GIT_IDENTITY };
  // A WSL project: the command runs in its Linux distribution, in the project's folder (a login shell, so its PATH).
  const wsl = process.platform === "win32" ? wslTarget(cwd) : undefined;
  // A project on another computer (SSHFS-Win's path): the command runs there over ssh, in the project's folder.
  const ssh = wsl ? undefined : sshTarget(cwd);
  // No keyboard: stdin is closed (EOF), so a command that asks for input ends at once instead of waiting until its
  // timeout (found on the PC: `date` in cmd asked "Enter the new date:" and held the chat for 120 s).
  const stdio: ["ignore", "pipe", "pipe"] = ["ignore", "pipe", "pipe"];
  const options = { windowsHide: true, env, stdio, detached: OWN_GROUP };
  return trackGroup(
    wsl
      ? spawn("wsl.exe", ["-d", wsl.distro, "--cd", wsl.dir, "--", "bash", "-lc", command], options)
      : ssh
        ? spawn("ssh", sshArgs(ssh, command), options)
        : spawn(command, { ...options, cwd, shell: true }),
  );
}

/**
 * Stops a process started with {@link spawnShell} together with its children (taskkill /T on Windows, its process
 * group elsewhere).
 *
 * A group is signalled only by the id of the process that leads it, so never KesherAI's own group; a process that
 * leads none is killed alone.
 *
 * @param pid - The child's process id.
 * @param child - The child, when it is still at hand.
 */
export function killTree(pid: number | undefined, child?: ChildProcess): void {
  if (process.platform === "win32") {
    if (pid) spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
    else child?.kill("SIGKILL");
    return;
  }
  const id = child?.pid ?? pid;
  // 0, 1 and negative numbers mean whole groups or every process to kill(2).
  if (id !== undefined && Number.isInteger(id) && id > 1 && id !== process.pid) {
    try {
      process.kill(-id, "SIGKILL");
      return;
    } catch {
      // no group with that id: already gone, or not a group leader
    }
    if (!child) {
      try {
        process.kill(id, "SIGKILL");
      } catch {
        // already gone
      }
      return;
    }
  }
  child?.kill("SIGKILL");
}

/** How long a command may sit silent after printing a question before it is stopped (see {@link waitsForInput}). */
export const INPUT_WAIT_MS = 30_000;

/**
 * Whether the end of a command's output reads as a question waiting for an answer from the keyboard ("Enter the new
 * date:", "Password:", "Continue? [Y/n]", "Overwrite (y/n)?"). Commands get no keyboard (stdin is closed), so most
 * end by themselves; this catches programs that wait anyway (they open the console directly).
 *
 * @param output - What the command printed so far.
 * @returns True when its last line looks like a prompt.
 */
export function waitsForInput(output: string): boolean {
  const last = (output.replace(/\s+$/, "").split(/\r?\n/).at(-1) ?? "").trim();
  if (!last || last.length > 200) return false;
  // Only clear questions: a build that printed "Compiling:" and works quietly must not be stopped.
  return /[[(](?:y\/n|yes\/no)[\])]\s*\??$/i.test(last) || /\b(password|passphrase)\b.*:$/i.test(last) || /\bpress (any key|enter)\b/i.test(last) || /^(enter|type|choose|select)\b[^.!]*[:?>]/i.test(last) || /\?$/.test(last);
}

/**
 * Runs a shell command (cmd on Windows, sh elsewhere), collecting its output.
 * Stopped on timeout or when `signal` aborts, with its child processes.
 *
 * @param command - Command line.
 * @param cwd - Working folder.
 * @param timeoutMs - Time limit.
 * @param signal - Abort to stop it.
 * @param onOutput - Gets the output as it comes (for a live view).
 * @param extraEnv - More variables (the project's environment).
 * @param detach - When given, a command that reaches the timeout (or is handed over by the user) moves to the
 *   background instead of being stopped; the user's Stop (`signal`) still stops it before that.
 * @param inputWaitMs - Silence after a prompt-like last line before the command is stopped as waiting for input.
 * @returns Output and exit code.
 */
export function runShell(command: string, cwd: string, timeoutMs: number, signal: AbortSignal, onOutput?: (text: string) => void, extraEnv: Record<string, string> = {}, detach?: ShellDetach, inputWaitMs = INPUT_WAIT_MS): Promise<ShellResult> {
  return new Promise<ShellResult>((resolvePromise) => {
    const child = spawnShell(command, cwd, extraEnv);
    let out = "";
    let lastOutputAt = Date.now();
    const onData = (b: Buffer) => {
      const text = b.toString();
      lastOutputAt = Date.now();
      out += text;
      onOutput?.(text);
      if (out.length > MAX_OUTPUT * 4) out = out.slice(-MAX_OUTPUT * 2);
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    let timedOut = false;
    let stopped = false;
    let waiting = false;
    let done = false;
    const kill = () => killTree(child.pid, child);
    // A command silent for inputWaitMs after printing a question is waiting for a keyboard it does not have: stop it
    // early with a clear reason instead of letting it run into the timeout.
    const watch = setInterval(() => {
      if (done || timedOut || stopped || Date.now() - lastOutputAt < inputWaitMs || !waitsForInput(out)) return;
      waiting = true;
      kill();
    }, Math.min(1000, Math.max(50, Math.floor(inputWaitMs / 4))));
    watch.unref?.();
    // Hands the running process to the background registry; if that refuses (limit), it is stopped as at a timeout.
    const handoff = () => {
      if (done) return;
      const note = detach?.adopt(child, out);
      if (note === undefined) {
        timedOut = true;
        kill();
        return;
      }
      done = true;
      clearTimeout(timer);
      clearInterval(watch);
      signal.removeEventListener("abort", onAbort);
      child.stdout?.off("data", onData);
      child.stderr?.off("data", onData);
      resolvePromise({ output: out, code: null, status: note });
    };
    const timer = setTimeout(() => {
      if (detach) return handoff();
      timedOut = true;
      kill();
    }, timeoutMs);
    const onAbort = () => {
      stopped = true;
      kill();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    detach?.onReady?.(handoff);
    const finish = (code: number | null, error?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(watch);
      signal.removeEventListener("abort", onAbort);
      const status = error
        ? `Could not start: ${error.message} Exit code unknown.`
        : waiting
          ? `Stopped: it waited for keyboard input for ${Math.round(inputWaitMs / 1000)} s with no new output. Commands run without a keyboard: pass the answer in the command instead (a flag such as --yes or /y, or a non-interactive form such as \`date /t\` on Windows, \`echo y | …\`). Exit code unknown.`
          : timedOut
          ? `Killed by timeout after ${timeoutMs / 1000} s. Exit code unknown.`
          : stopped
            ? `Killed by stop. Exit code ${code ?? "unknown"}.`
            : `Exit code ${code ?? "unknown"}.`;
      resolvePromise({ output: out, code: error || timedOut ? null : code, status });
    };
    child.on("error", (err) => finish(null, err));
    child.on("close", (code) => finish(code));
    // A program started in the background (Windows "start", or "app &") keeps the output pipes open after the
    // shell itself has exited, so "close" only comes when that program quits (a game started this way held the
    // chat until it was closed). The shell's own exit is the end: wait a moment for the last output, then stop reading.
    child.on("exit", (code) => {
      setTimeout(() => {
        if (done) return;
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(code);
      }, 1500);
    });
  });
}


/** A folder of the system's own, for commands that belong to no project. */
export function systemFolder(): string {
  return process.platform === "win32" ? `${process.env.SystemRoot ?? "C:\\Windows"}\\System32` : "/";
}

/**
 * Reloads PATH from the system after something was installed, so new
 * programs (Python, Java, …) are found without restarting KesherAI. On
 * Windows it reads the machine and user PATH from the registry; elsewhere
 * it adds the usual install folders.
 */
export async function refreshPath(): Promise<void> {
  const current = process.env.PATH ?? process.env.Path ?? "";
  let fresh: string[] = [];
  if (process.platform === "win32") {
    const r = await runShell(
      `powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"`,
      systemFolder(),
      15_000,
      new AbortController().signal,
    );
    if (r.code === 0) fresh = r.output.trim().split(";");
  } else {
    fresh = ["/opt/homebrew/bin", "/usr/local/bin", `${process.env.HOME ?? ""}/.local/bin`, `${process.env.HOME ?? ""}/.cargo/bin`];
  }
  const sepChar = process.platform === "win32" ? ";" : ":";
  const parts = [...new Set([...current.split(sepChar), ...fresh].map((p) => p.trim()).filter(Boolean))];
  const joined = parts.join(sepChar);
  process.env.PATH = joined;
  if (process.platform === "win32") process.env.Path = joined;
}
