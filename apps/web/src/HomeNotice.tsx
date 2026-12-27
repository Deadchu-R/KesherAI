/**
 * The Home's one small notice (the calm Home): "updated to X" and "continue what was running" as one line. A tap on
 * its action opens the details under it; closing it remembers the version and puts the unfinished work off.
 */
import { useState } from "react";
import { L } from "./pages/InboxBell";
import { ResumeList, useResume } from "./ResumeCard";
import { UpdatedDetails, useUpdated } from "./UpdatedCard";
import { Button } from "./ui/Button";
import { IconButton } from "./ui/IconButton";
import { Card } from "./ui/Look";

/** @returns The notice, or nothing when there is no news and nothing was cut off. */
export function HomeNotice() {
  const updated = useUpdated();
  const resume = useResume();
  const [open, setOpen] = useState(false);
  const waiting = resume.later ? 0 : resume.items.length;
  const card = updated.card;
  if (!card && !waiting) return null;
  const close = () => {
    updated.close();
    if (waiting) resume.hide();
  };
  const words = card
    ? updated.remote ? L(`המחשב עודכן לגרסה ${card.version}`, `The PC was updated to ${card.version}`) : L(`עודכן לגרסה ${card.version}`, `Updated to ${card.version}`)
    : L("המשך את מה שרץ", "Continue what was running");
  const more = card && waiting ? L("אפשר להמשיך את מה שרץ", "you can continue what was running") : !card ? L(`${waiting} נעצרו באמצע`, `${waiting} stopped midway`) : "";
  return (
    <section className="hm-notice" role="status">
      <div className="hm-line">
        <span className="hm-one">{words}{more && ` · ${more}`}</span>
        <Button variant="link" aria-expanded={open} onClick={() => setOpen(!open)}>{waiting ? L("המשך", "Continue") : L("מה חדש", "What's new")}</Button>
        <IconButton aria-label={L("סגירה", "Close")} onClick={close}>✕</IconButton>
      </div>
      {open && waiting > 0 && <Card variant="card" className="stack resume-body"><ResumeList resume={resume} /></Card>}
      {open && card && <Card variant="card" className="stack updated-body"><UpdatedDetails card={card} remote={updated.remote} close={updated.close} /></Card>}
    </section>
  );
}
