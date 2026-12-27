import { useEffect, useState } from "react";
import { api } from "./api";
import { glanceLevel, glanceLine, healthGlance, type HealthSnapshot } from "./health-glance";
import { getLocale, he$ } from "./i18n";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The chat's card for PC Health: the numbers in one line ("Processor 34% · 62°C · RTX 3090 71°C · Memory 18/64 GB"),
 * a dot for the worst level, and Open (the whole page, full screen on the phone). Read once when shown; over remote
 * it asks the PC like the page does.
 */
export function HealthChatCard({ title, onOpen }: { title: string; onOpen: () => void }) {
  const [line, setLine] = useState<{ text: string; level: string } | null | "failed">(null);
  useEffect(() => {
    let alive = true;
    void api<HealthSnapshot>(`/api/pc-health?lang=${getLocale()}`).then(
      (d) => {
        const g = healthGlance(d, getLocale() === "he");
        if (alive) setLine({ text: glanceLine(g), level: glanceLevel(g) });
      },
      () => alive && setLine("failed"),
    );
    return () => {
      alive = false;
    };
  }, []);
  const sub = line === null ? L("בודק…", "Checking…") : line === "failed" ? L("המחשב לא ענה. פתח לנסות שוב.", "The PC did not answer. Open to try again.") : line.text;
  return (
    <Card as="button" variant="bare" type="button" className="item-card health-chat-card" onClick={onOpen} aria-label={`${L("פתיחה", "Open")}: ${title}`}>
      <span className="item-card-icon" aria-hidden>🩺</span>
      <span className="item-card-text"><strong dir="auto">{title}</strong><small className="muted" dir="auto">{sub}</small></span>
      {line && line !== "failed" && <span className={`health-dot glance-dot ${line.level}`} role="img" aria-label={line.level === "bad" ? L("דחוף", "Urgent") : line.level === "warn" ? L("כדאי לבדוק", "Worth a look") : L("תקין", "Fine")} />}
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </Card>
  );
}
