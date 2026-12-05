/** Shared shapes of the Companion: the status it reports and the answer to a command. */

/** A message in both languages (the interface picks one; logs and Claude get both). */
export interface Say {
  en: string;
  he: string;
}

/** Where an update is: nothing running, or the step it is in. */
export type UpdatePhase = "idle" | "checking" | "downloading" | "installing" | "error";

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
  /** Free space on the system drive (the one an update needs). */
  disk: { drive: string; freeBytes?: number; lowForUpdate: boolean };
  watchdog: { used: number; max: number; stoppedByUser: boolean };
  update: { phase: UpdatePhase; latest?: string; available?: boolean; error?: Say };
  /** Whether the Companion starts with Windows (opt-in). */
  autostart: boolean;
}

/** The answer to one command. */
export interface CommandResult {
  ok: boolean;
  say: Say;
  status?: CompanionStatus;
}

/** The commands that may be called from outside (tray, phone, Claude). Anything else is refused. */
export const COMMANDS = ["status", "open", "start", "stop", "restart", "repair", "update", "autostart", "chat"] as const;
/** One of {@link COMMANDS}. */
export type CommandName = (typeof COMMANDS)[number];

/** A single event in a companion chat stream (NDJSON line). */
export type ChatEvent =
  | { type: "start"; id: string }
  | { type: "text"; delta: string }
  | { type: "tool"; name: string; state: "start" | "end"; ok?: boolean }
  | { type: "error"; message: string }
  | { type: "end"; id: string };

/** Body of POST /api/companion/chat. */
export interface ChatRequest {
  message: string;
  session?: string;
}
