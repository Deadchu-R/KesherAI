/**
 * Starting an update's installer, and the downloaded one that waits for the next quit. One owner for both, so that
 * one installer is started once, and a start that fails is never silent: it is written to the log and shown.
 *
 * No Electron here, so it is tested on its own.
 */

/** A downloaded installer that waits for the next restart or quit. */
export interface StagedInstaller {
  file: string;
  version?: string;
}

/** The part of a child process used here. */
export interface InstallerChild {
  pid?: number | undefined;
  once(event: "spawn", listener: () => void): unknown;
  once(event: "exit", listener: (code: number | null) => void): unknown;
  on(event: "error", listener: (err: Error) => void): unknown;
  unref(): void;
}

/** What {@link InstallerStarter} needs from the app. */
export interface InstallerStartDeps {
  /** Starts a detached program. */
  spawn(file: string, args: string[]): InstallerChild;
  /** Writes a line to the app's log. */
  log(line: string): void;
  /** Tells the owner that the installer did not start, with the reason. */
  tell(reason: string): void;
}

/** Owns the staged installer and starts installers. */
export class InstallerStarter {
  private waiting: StagedInstaller | undefined;
  /** An installer was started and has not ended: no second one beside it. */
  private running = false;

  constructor(private readonly deps: InstallerStartDeps) {}

  /** The installer that waits for the next restart or quit. */
  get staged(): StagedInstaller | undefined {
    return this.waiting;
  }

  /** Keeps a downloaded installer for the next restart or quit. */
  stage(installer: StagedInstaller): void {
    this.waiting = installer;
  }

  /**
   * Starts an installer now. A staged one is dropped first, so the quit that follows does not start it again; it comes
   * back when the start fails.
   *
   * @param file - The installer.
   * @param args - Its arguments.
   * @returns The installer's end (the exit code, or null when it could not be told), once it really started.
   * @throws Error when it did not start (already logged and shown).
   */
  async start(file: string, args: string[]): Promise<{ exited: Promise<number | null> }> {
    if (this.running) throw new Error("An update is already being installed.");
    const kept = this.waiting;
    this.waiting = undefined;
    this.running = true;
    try {
      const child = this.deps.spawn(file, args);
      const exited = new Promise<number | null>((resolve) => {
        child.once("exit", (code) => {
          this.running = false;
          resolve(code);
        });
        child.on("error", () => resolve(null));
      });
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.on("error", reject);
      });
      child.unref();
      this.deps.log(`update installer started: ${file}`);
      return { exited };
    } catch (err) {
      this.running = false;
      this.waiting ??= kept;
      this.failed((err as Error).message);
      throw new Error(`The update's installer could not start: ${(err as Error).message}`);
    }
  }

  /**
   * As the app closes: starts the staged installer, unless one already runs. Never throws.
   *
   * @param args - The installer's arguments.
   * @param before - Called with the installer just before it starts.
   */
  startOnQuit(args: string[], before: (installer: StagedInstaller) => void): void {
    const next = this.waiting;
    if (!next || this.running) return;
    this.waiting = undefined;
    try {
      before(next);
      const child = this.deps.spawn(next.file, args);
      // The app may be gone before the error event: a child with no process id did not start.
      let told = false;
      const fail = (reason: string) => {
        if (told) return;
        told = true;
        this.failed(reason);
      };
      child.on("error", (err) => fail(err.message));
      if (child.pid === undefined) this.deps.log(`update on quit could not start: ${next.file}`);
      else this.deps.log(`update installer started on quit: ${next.file}`);
      child.unref();
    } catch (err) {
      this.failed((err as Error).message);
    }
  }

  /** Logs and shows a start that failed (also for an installer that is opened rather than spawned). */
  failed(reason: string): void {
    this.deps.log(`update installer could not start: ${reason}`);
    try {
      this.deps.tell(reason);
    } catch (err) {
      this.deps.log(`could not show the update failure: ${(err as Error).message}`);
    }
  }
}
