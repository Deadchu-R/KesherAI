/**
 * The command handler: what "open / start / stop / restart / repair / update KesherAI" do. The tray menu, the status
 * page, the phone (through the hub or KesherAI's proxy) and Claude (MCP) all end here, so a command means the same
 * everywhere and the rules live in one place. Everything it touches comes in through {@link CommandDeps}, so the tests
 * run it without processes.
 */
import { COMMANDS, type CommandName, type CommandResult, type CompanionStatus, type Say } from "./types.js";
import type { Watchdog } from "./watchdog.js";

/** How long the watchdog stays quiet while a restart or an update takes KesherAI down on purpose. */
export const HOLD_MS = 5 * 60_000;

/** What the commands need from the computer. */
export interface CommandDeps {
  watchdog: Watchdog;
  now: () => number;
  /** Reads the whole status (process, API, version, disk, update, autostart). */
  status: () => Promise<CompanionStatus>;
  /** Starts KesherAI (`headless`: no window, as the watchdog does). */
  startApp: (headless: boolean) => Promise<void>;
  /** Closes KesherAI (kindly first, by force after a few seconds). */
  stopApp: () => Promise<void>;
  /** Looks for a newer version, downloads it, checks it, closes KesherAI and installs it. */
  updateApp: () => Promise<CommandResult>;
  /** Turns "start with Windows" (elsewhere: start at sign-in) on or off. */
  setAutostart: (on: boolean) => Promise<void>;
  /** The system it runs on (process.platform; default the real one), for the words of the answer. */
  system?: string;
  /** The chat with Claude Code (chat.ts `ChatService.handle`): its commands never wait for the others. */
  chat: (name: ChatCommandName, arg: unknown) => Promise<CommandResult>;
}

/** The commands that belong to the chat (stage 2). */
export const CHAT_COMMANDS = ["chat", "chat-state", "chat-approve", "chat-stop", "folders"] as const;
/** One of {@link CHAT_COMMANDS}. */
export type ChatCommandName = (typeof CHAT_COMMANDS)[number];
const isChatCommand = (n: CommandName): n is ChatCommandName => (CHAT_COMMANDS as readonly string[]).includes(n);

const say = (en: string, he: string): Say => ({ en, he });

/** Whether a name from outside is one of the commands. */
export function isCommand(name: unknown): name is CommandName {
  return typeof name === "string" && (COMMANDS as readonly string[]).includes(name);
}

/**
 * A handler that runs one command at a time (a second one while the first runs is told to wait, so "update" and
 * "restart" pressed together never fight over the same process).
 *
 * @param d - What the commands need.
 * @returns The function that runs a command by name, with its optional argument.
 */
export function commandHandler(d: CommandDeps): (name: unknown, arg?: unknown) => Promise<CommandResult> {
  let running = false;
  return async (name, arg) => {
    if (!isCommand(name)) return { ok: false, say: say("Unknown command.", "פקודה לא מוכרת.") };
    // Reading the status never conflicts with a running command.
    if (name === "status") return { ok: true, say: say("Status read.", "המצב נקרא."), status: await d.status() };
    // The chat answers at once (it works in the background) and is never blocked by an update or a restart.
    if (isChatCommand(name)) return d.chat(name, arg).catch((err: Error) => ({ ok: false, say: say(`Failed: ${err.message}`, `נכשל: ${err.message}`) }));
    if (running) return { ok: false, say: say("Another command is still running; try again in a moment.", "פקודה אחרת עדיין רצה; נסו שוב בעוד רגע.") };
    running = true;
    try {
      const r = await run(d, name, arg);
      return { ...r, status: await d.status() };
    } catch (err) {
      return { ok: false, say: say(`Failed: ${(err as Error).message}`, `נכשל: ${(err as Error).message}`) };
    } finally {
      running = false;
    }
  };
}

async function run(d: CommandDeps, name: Exclude<CommandName, "status" | ChatCommandName>, arg: unknown): Promise<CommandResult> {
  const before = await d.status();
  switch (name) {
    case "open":
    case "start": {
      // Opening a running KesherAI starts it again on purpose: it is a single-instance app, so this brings its window up.
      d.watchdog.userStarted();
      if (before.app.running && name === "start") return { ok: true, say: say("KesherAI is already running.", "KesherAI כבר רץ.") };
      await d.startApp(false);
      return { ok: true, say: say("Opening KesherAI.", "פותח את KesherAI.") };
    }
    case "stop": {
      if (!before.app.running) return { ok: true, say: say("KesherAI is not running.", "KesherAI לא רץ.") };
      d.watchdog.userStopped();
      await d.stopApp();
      return { ok: true, say: say("KesherAI was closed.", "KesherAI נסגר.") };
    }
    case "restart": {
      d.watchdog.pauseFor(d.now(), HOLD_MS);
      if (before.app.running) await d.stopApp();
      d.watchdog.userStarted();
      await d.startApp(false);
      return { ok: true, say: say("Restarting KesherAI.", "מפעיל מחדש את KesherAI.") };
    }
    case "repair": {
      // Healthy: leave it alone. Down: start it. Running but not answering (hung): close it and start it again.
      if (before.app.running && before.app.apiAnswering) return { ok: true, say: say("KesherAI is healthy; nothing to repair.", "KesherAI תקין; אין מה לתקן.") };
      d.watchdog.pauseFor(d.now(), HOLD_MS);
      if (before.app.running) await d.stopApp();
      d.watchdog.userStarted();
      await d.startApp(false);
      return { ok: true, say: before.app.running ? say("KesherAI did not answer: restarted it.", "KesherAI לא ענה: הופעל מחדש.") : say("KesherAI was down: started it.", "KesherAI היה כבוי: הופעל.") };
    }
    case "update": {
      d.watchdog.pauseFor(d.now(), HOLD_MS);
      return d.updateApp();
    }
    case "autostart": {
      if (typeof arg !== "boolean") return { ok: false, say: say('Send true or false for "autostart".', 'שלחו true או false עבור "autostart".') };
      await d.setAutostart(arg);
      if ((d.system ?? process.platform) !== "win32") {
        return { ok: true, say: arg ? say("The Companion will start when you sign in.", "ה-Companion יופעל כשתיכנסו למחשב.") : say("The Companion will not start when you sign in.", "ה-Companion לא יופעל כשתיכנסו למחשב.") };
      }
      return { ok: true, say: arg ? say("The Companion will start with Windows.", "ה-Companion יופעל עם Windows.") : say("The Companion will not start with Windows.", "ה-Companion לא יופעל עם Windows.") };
    }
  }
}
