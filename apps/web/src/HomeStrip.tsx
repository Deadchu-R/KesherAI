/**
 * The Home's one thin strip for the computer's state and today (the calm Home): a line with the numbers that matter,
 * opening to the computer's card and today's schedule.
 */
import { useState } from "react";
import { getLocale } from "./i18n";
import { L } from "./pages/InboxBell";
import { HomeToday, type useToday } from "./HomeToday";
import type { Live } from "./HomeRunning";
import { Card } from "./ui/Look";
import { Button } from "./ui/Button";

const gib = (b: number) => (b / 1024 ** 3).toFixed(1);
const hour = (at: number) => new Date(at).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit" });

function Meter({ label, value, pct }: { label: string; value: string; pct: number }) {
  return (
    <>
      <div className="hm-row"><span className="hm-grow hm-muted">{label}</span><b dir="ltr">{value}</b></div>
      <progress className="home-bar" max={100} value={Math.min(100, Math.max(0, pct))} aria-label={label} />
    </>
  );
}

/** The computer's name, health link, graphics card meters and loaded model. */
function ComputerCard({ live }: { live: Live }) {
  const card = live.pc?.cards[0];
  return (
    <Card tone={live.pc ? "good" : "idle"}>
      <div className="hm-row">
        <b className="hm-grow hm-title"><bdi dir="ltr">{live.name ?? location.hostname}</bdi></b>
        <a className="pill" href="#/health">{L("בריאות המחשב", "PC health")}</a>
      </div>
      {card && <Meter label={L("כרטיס מסך", "Graphics card")} value={`${Math.round(card.util)}% · ${Math.round(card.temp)}°`} pct={card.util} />}
      {card && <Meter label={L("זיכרון וידאו", "Video memory")} value={`${gib(card.memUsed)} / ${gib(card.memTotal)} GB`} pct={(card.memUsed / card.memTotal) * 100} />}
      {live.pc && <p className="hm-muted">{live.pc.model ? <><bdi>{live.pc.model}</bdi> · {L("טעון", "loaded")}</> : L("אין מודל טעון", "No model loaded")}</p>}
    </Card>
  );
}

/** The phone's card of the computer it is on: graphics card and model in one line, remote control and health. */
export function PcCard({ live }: { live: Live }) {
  const card = live.pc?.cards[0];
  const model = live.pc && (live.pc.model ? L("מודל אחד טעון", "one model loaded") : L("אין מודל טעון", "no model loaded"));
  return (
    <Card tone={live.pc ? "good" : "idle"}>
      <b className="hm-title"><bdi dir="ltr">{live.name ?? location.hostname}</bdi></b>
      {live.pc && <p className="hm-muted">{card && <>{L("כרטיס מסך", "GPU")} <bdi dir="ltr">{Math.round(card.util)}% · {Math.round(card.temp)}°</bdi> · </>}{model}</p>}
      <div className="hm-pc-acts">
        <a className="btn" href="#/remote">{L("שליטה מרחוק", "Remote control")}</a>
        <a className="btn" href="#/health">{L("בריאות המחשב", "PC health")}</a>
      </div>
    </Card>
  );
}

/** @param props - What shows in the strip (`pc` and `today` follow the user's hidden parts). */
export function HomeStrip({ live, schedule, pc, today }: { live: Live; schedule: ReturnType<typeof useToday>; pc: boolean; today: boolean }) {
  const [open, setOpen] = useState(false);
  const card = pc ? live.pc?.cards[0] : undefined;
  const items = today ? schedule?.today : undefined;
  const nextAt = today ? [...(schedule?.today ?? []), ...(schedule?.next ? [schedule.next] : [])].find((r) => r.at !== undefined && r.at > Date.now())?.at : undefined;
  if (!card && !(today && schedule)) return null;
  return (
    <div className="hm-strip">
      <Button className="hm-line" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="hm-muted">{card ? L("מחשב", "PC") : L("היום", "Today")}</span>
        <span className="hm-one">
          {card && <>{L("כרטיס מסך", "GPU")} <b dir="ltr">{Math.round(card.util)}%</b> · <span className="hm-wide-only">{L("זיכרון וידאו", "video memory")}</span><span className="hm-narrow-only">VRAM</span> <b dir="ltr">{gib(card.memUsed)}/{Math.round(card.memTotal / 1024 ** 3)} GB</b></>}
          {!card && items && (items.length ? L(`${items.length} בלוח הזמנים`, `${items.length} on the schedule`) : L("אין שום דבר להיום", "nothing today"))}
          {nextAt !== undefined && <span className="hm-wide-only"> · {L("הבא", "next")}: <bdi dir="ltr">{hour(nextAt)}</bdi></span>}
        </span>
        <span className="hm-muted hm-note">{open ? L("לסגור", "Close") : L("פרטים", "Details")}</span>
      </Button>
      {open && pc && live.pc && <ComputerCard live={live} />}
      {open && today && <HomeToday schedule={schedule} />}
    </div>
  );
}
