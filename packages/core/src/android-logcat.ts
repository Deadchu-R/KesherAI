import { redact } from "./fault-log.js";

const LEVELS = "VDIWEFA";
const THREADTIME = /^\d\d-\d\d\s+\d\d:\d\d:\d\d\.\d+\s+(\d+)\s+\d+\s+([VDIWEFA])\s+(.+?):(?: (.*)|$)$/;
const CREDENTIAL = /(["']?(?:authorization|proxy-authorization|(?:set-)?cookie)["']?\s*[:=]\s*).*/gi;
const SECRET_FIELD = /(["']?[\w-]*(?:token|secret|password|passwd|api[-_]?key|session[-_]?id)[\w-]*["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s&,;}]+)/gi;

interface LogcatQuery { pid?: string; tag?: string; level?: string; regex?: string }

/** Validates the requested PID, exact tag, minimum level and optional message regex. */
export function logcatFilter({ pid = "", tag = "", level = "V", regex = "" }: LogcatQuery) {
  if ([pid, tag, level, regex].some((value) => typeof value !== "string")) throw new Error("filter");
  if ((pid && !/^[1-9]\d{0,9}$/.test(pid)) || tag.length > 128 || regex.length > 256) throw new Error("filter");
  const minimum = LEVELS.indexOf(level === "A" ? "F" : level);
  if (minimum < 0 || level.length !== 1) throw new Error("filter");
  if (regex) new RegExp(regex, "u");
  return { pid, tag, minimum, regex };
}

/** Reads a threadtime row and removes credential values before the row leaves the server. */
export function logcatEntry(line: string) {
  const entry = THREADTIME.exec(line);
  if (!entry) return;
  const [, pid = "", level = "", rawTag = "", message = ""] = entry;
  const safe = (value: string) => redact(value.replace(CREDENTIAL, "$1…")
    .replace(SECRET_FIELD, "$1…")
    .replace(/\bBearer\s+[^\s,"';]+/gi, "Bearer …")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*\b/g, "…"));
  return { pid, tag: rawTag.trim(), severity: LEVELS.indexOf(level === "A" ? "F" : level), message: safe(message), text: safe(line) };
}

/** Collects the latest Java exception or native tombstone independently of the display filters. */
export class LogcatCrash {
  private key = "";
  private collected: string[] = [];
  private size = 0;
  private nativeHeader?: { key: string; lines: string[] };

  /** @param targetPid - When set, collect crashes of this process, including its debuggerd report. */
  constructor(private targetPid = "") {}

  /** Adds one redacted row and returns an updated crash snapshot when it changes. */
  add(entry: NonNullable<ReturnType<typeof logcatEntry>>): string | undefined {
    const { pid, tag, message, text } = entry;
    const key = `${pid}:${tag}`;
    const nativeStart = tag === "DEBUG" && /^\*\*\* \*\*\*/.test(message);
    if (nativeStart && this.targetPid) {
      this.nativeHeader = { key, lines: [text] };
      return;
    }
    const pending = this.nativeHeader;
    if (pending?.key === key) {
      const owner = /^pid:\s*(\d+)\b/i.exec(message)?.[1];
      if (!owner && pending.lines.length < 12) {
        pending.lines.push(text);
        return;
      }
      this.nativeHeader = undefined;
      if (owner !== this.targetPid) return;
      this.key = key;
      this.collected = pending.lines;
      this.size = pending.lines.join("\n").length + 1;
    } else if ((!this.targetPid || this.targetPid === pid) && (nativeStart ||
        (tag === "AndroidRuntime" && /^FATAL EXCEPTION\b/.test(message)) ||
        (tag === "libc" && /^Fatal signal\b/.test(message)))) {
      this.key = key;
      this.collected = [];
      this.size = 0;
    }
    if (key !== this.key || entry.severity < LEVELS.indexOf("E") || this.collected.length >= 80 || this.size + text.length + 1 > 12_000) return;
    this.collected.push(text);
    this.size += text.length + 1;
    return this.collected.join("\n");
  }
}
