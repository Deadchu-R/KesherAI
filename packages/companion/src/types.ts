/** Shared shapes of the Companion: the status it reports and the answer to a command. */

/** A message in both languages (the interface picks one; logs and Claude get both). */
export interface Say {
  en: string;
  he: string;
}

/** Where an update is: nothing running, or the step it is in. */
export type UpdatePhase = "idle" | "checking" | "downloading" | "installing" | "error";

/** What the Companion found out about the user's Claude Code CLI (`claude --version` + `claude auth status --json`). */
export interface ClaudeCliHealth {
  /** The program runs on this computer. */
  installed: boolean;
  /** Its version, from `claude --version`. */
  version?: string;
  /** Whether Claude Code itself says the user is signed in (undefined: its answer could not be read). */
  signedIn?: boolean;
  /** How the user signed in: their subscription, an API key (not a valid account for the chat) or none. */
  account?: "subscription" | "api-key" | "none";
  /** The subscription plan, when the CLI says it. */
  plan?: string;
}

/** What the Companion reports about KesherAI and itself (the tray, the status page, the phone and Claude read it). */
export interface CompanionStatus {
  /** When this reading was taken (ms). */
  at: number;
  companion: { version: string; pid: number; startedAt: number };
  app: {
    /** KesherAI's own process is running. */
    running: boolean;
    /** KesherAI's API answers on this PC (a running process that does not answer is hung or still starting). */
    apiAnswering: boolean;
    /** KesherAI's version, when its API answered. */
    version?: string;
    /** The job KesherAI says it is busy with (a long scan), when it said. */
    busy?: string;
  };
  /** The user's Claude Code CLI (install and login), checked in the background; absent until the first check ends. */
  claude?: ClaudeCliHealth;
  /** Free space on the system drive (the one an update needs). */
  disk: { drive: string; freeBytes?: number; lowForUpdate: boolean };
  watchdog: { used: number; max: number; stoppedByUser: boolean };
  update: { phase: UpdatePhase; latest?: string; available?: boolean; error?: Say };
  /** Whether the Companion starts when the user signs in (opt-in; "Start with Windows" on Windows). */
  autostart: boolean;
  /** The system the Companion runs on (process.platform), so a page on the phone names the switch right. */
  system?: string;
}

/** The answer to one command. */
export interface CommandResult {
  ok: boolean;
  say: Say;
  status?: CompanionStatus;
  /** The chat's state (the chat commands answer with it; see chat.ts). */
  chat?: ChatState;
}

/** A progress line of the running chat: a tool Claude is using, or text it said. */
export interface ChatProgress {
  kind: "tool" | "text";
  text: string;
}

/** An action Claude wants that needs the user's yes (shown as an Approve/Deny card on the phone). */
export interface ChatPending {
  id: string;
  tool: string;
  /** What it wants to do (the command or the file), short. */
  summary: string;
  /** `high`: a shell command or an unknown tool, so the phone must pick the number shown on the PC. */
  risk: "medium" | "high";
  /** For `high` only: three numbers to pick from; the right one is shown on the PC (tray notice), not here. */
  choices?: number[];
}

/** What the phone shows for the chat with Claude Code. */
export interface ChatState {
  /** Whether a message is being worked on now. */
  busy: boolean;
  /** The folders the user approved. */
  folders: string[];
  /** The folder of the current or last message. */
  folder?: string;
  progress: ChatProgress[];
  /** Claude's last answer. */
  reply?: string;
  error?: Say;
  pending?: ChatPending;
}

/** The commands that may be called from outside (tray, phone, Claude). Anything else is refused. */
export const COMMANDS = ["status", "open", "start", "stop", "restart", "repair", "update", "autostart", "chat", "chat-state", "chat-approve", "chat-stop", "folders"] as const;
/** One of {@link COMMANDS}. */
export type CommandName = (typeof COMMANDS)[number];
