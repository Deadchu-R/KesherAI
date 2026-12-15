import { useEffect, useRef, useState, type FormEvent } from "react";
import { withToken } from "../api";
import { createConversation, toast } from "../library";
import { openWithDraft } from "../phone";
import { L } from "../StatusSurfaceShell";
import "./android-logcat.css";

const LEVELS = [
  ["V", "הכול", "Verbose"], ["D", "ניפוי שגיאות", "Debug"], ["I", "מידע", "Info"],
  ["W", "אזהרה", "Warning"], ["E", "שגיאה", "Error"], ["F", "קריטי", "Fatal"],
] as const;

function logcatError(code: string) {
  switch (code) {
    case "filter": return L("בדקו את המסננים ואת הביטוי הרגולרי.", "Check the filters and regular expression.");
    case "regex": return L("הביטוי הרגולרי לקח יותר מדי זמן. נסו ביטוי פשוט יותר.", "The regular expression took too long. Try a simpler one.");
    case "busy": return L("יש יותר מדי שידורי logcat פתוחים.", "Too many logcat streams are open.");
    case "adb": return L("שידור ה-USB הסתיים. בדקו ש-ADB זמין ושמחובר מכשיר אחד שמורשה לניפוי שגיאות.", "The USB stream ended. Check that ADB is available and one USB device is connected and authorized for debugging.");
    default: return L("החיבור ל-logcat נותק.", "The logcat connection closed.");
  }
}

/** Shows live USB Android logs and opens the latest redacted crash in a new chat draft. */
export function AndroidLogcat() {
  const socket = useRef<WebSocket | null>(null);
  const output = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  const [state, setState] = useState<"idle" | "connecting" | "live">("idle");
  const [error, setError] = useState("");
  const [lines, setLines] = useState<string[]>([]);
  const [crash, setCrash] = useState("");
  const [exporting, setExporting] = useState(false);

  useEffect(() => () => {
    const ws = socket.current;
    socket.current = null;
    ws?.close();
  }, []);
  useEffect(() => {
    if (output.current && following.current) output.current.scrollTop = output.current.scrollHeight;
  }, [lines]);

  const stop = () => {
    const ws = socket.current;
    socket.current = null;
    ws?.close();
    setState("idle");
  };

  const start = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const query = new URLSearchParams();
    for (const [key, value] of data) if (typeof value === "string" && value.trim()) query.set(key, key === "regex" ? value : value.trim());
    stop();
    setError("");
    setLines([]);
    setCrash("");
    following.current = true;
    const url = new URL(withToken(`/api/phones/logcat?${query}`), location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url);
    socket.current = ws;
    setState("connecting");
    ws.onopen = () => { if (socket.current === ws) setState("live"); };
    ws.onmessage = ({ data }) => {
      if (socket.current !== ws || typeof data !== "string") return;
      try {
        const event: { type?: string; lines?: unknown; report?: unknown; code?: unknown } = JSON.parse(data);
        if (event.type === "lines" && Array.isArray(event.lines)) {
          const rows = event.lines.filter((line): line is string => typeof line === "string");
          setLines((previous) => [...previous, ...rows].slice(-300));
        } else if (event.type === "crash" && typeof event.report === "string") setCrash(event.report);
        else if (event.type === "error" && typeof event.code === "string") setError(event.code);
      } catch {
        // Ignore malformed frames from an incompatible server.
      }
    };
    ws.onclose = () => {
      if (socket.current !== ws) return;
      stop();
      setError((code) => code || "closed");
    };
  };

  const exportCrash = async () => {
    setExporting(true);
    try {
      const id = await createConversation({ kind: "chat" }, { open: false });
      if (id) openWithDraft(id, `${L("עזרו לי לאבחן את קריסת Android הבאה לפי פלט logcat.", "Help me diagnose this Android crash from the logcat output.")}\n\n${crash}`);
    } catch {
      toast(L("לא הצלחנו לפתוח צ׳אט לקריסה.", "Could not open a chat for the crash."));
    } finally {
      setExporting(false);
    }
  };

  return (
    <details className="android-logcat card" onToggle={(event) => { if (!event.currentTarget.open && socket.current) stop(); }}>
      <summary>{L("יומן Android בזמן אמת (USB)", "Live Android logcat (USB)")}</summary>
      <form className="stack" onSubmit={start}>
        <div className="android-logcat-filters">
          <label className="stack small">PID<input name="pid" dir="ltr" inputMode="numeric" pattern="[1-9][0-9]{0,9}" /></label>
          <label className="stack small">{L("תגית מדויקת", "Exact tag")}<input name="tag" dir="ltr" maxLength={128} /></label>
          <label className="stack small">{L("ביטוי רגולרי בהודעה", "Message regex")}<input name="regex" dir="ltr" maxLength={256} /></label>
          <label className="stack small">{L("רמה מינימלית", "Minimum level")}<select name="level">{LEVELS.map(([value, he, en]) => <option value={value} key={value}>{L(he, en)}</option>)}</select></label>
        </div>
        <div className="row wrap">
          <button className="primary" type="submit">{state === "idle" ? L("התחלת שידור", "Start stream") : L("החלת מסננים", "Apply filters")}</button>
          <button type="button" disabled={state === "idle"} onClick={stop}>{L("עצירה", "Stop")}</button>
          <button type="button" disabled={!crash || exporting} onClick={() => void exportCrash()}>{L("ייצוא קריסה לצ׳אט", "Export crash to chat")}</button>
        </div>
      </form>
      <p className="small muted" role="status">{error ? logcatError(error) : state === "connecting" ? L("מתחבר…", "Connecting…") : state === "live" ? L("השידור פעיל. פרטי גישה מזוהים מוסתרים.", "Streaming. Recognized credentials are redacted.") : L("השידור נעצר.", "Stream stopped.")}</p>
      {!!lines.length && <pre className="android-logcat-output" ref={output} dir="ltr" tabIndex={0} aria-label={L("פלט logcat", "Logcat output")} onScroll={(event) => {
        const box = event.currentTarget;
        following.current = box.scrollHeight - box.clientHeight - box.scrollTop < 24;
      }}>{lines.join("\n")}</pre>}
    </details>
  );
}
