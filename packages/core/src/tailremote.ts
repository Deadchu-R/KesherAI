import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

type TailRemoteCommand = "status" | "wake";
type TailRemoteResult =
  | { state: "disabled" | "missing" | "failed" }
  | { state: "ok"; output: string };

async function runTailRemote(executable: string, command: TailRemoteCommand): Promise<string> {
  const { stdout } = await execFileAsync(executable, [command], {
    timeout: 10_000,
    maxBuffer: 64 * 1024,
    windowsHide: true,
  });
  return stdout.trim();
}

/** Optional access to a locally installed TailRemote CLI. */
export class TailRemote {
  /**
   * Creates a wrapper without probing the CLI.
   * @param enabled - Explicit opt-in, defaulting to KESHER_TAILREMOTE_ENABLED=1.
   * @param run - Executes one of the two supported CLI commands.
   */
  constructor(
    private readonly enabled = process.env.KESHER_TAILREMOTE_ENABLED === "1",
    private readonly run = runTailRemote,
  ) {}

  /** Runs the status command to check whether TailRemote is available. */
  status(): Promise<TailRemoteResult> {
    return this.execute("status");
  }

  /** Runs the wake command for the locally configured TailRemote setup. */
  wake(): Promise<TailRemoteResult> {
    return this.execute("wake");
  }

  private async execute(command: TailRemoteCommand): Promise<TailRemoteResult> {
    if (!this.enabled) return { state: "disabled" };
    try {
      return { state: "ok", output: await this.run("tailremote", command) };
    } catch (error) {
      return { state: (error as NodeJS.ErrnoException)?.code === "ENOENT" ? "missing" : "failed" };
    }
  }
}
