/**
 * The Home's edit mode (PersonalHome): every block with a drag handle and a menu (move, hide, smaller, "why am I
 * seeing this"), and the switches that add the opt-in parts. Nothing is saved until Done.
 */
import { useState, type ReactNode } from "react";
import { L } from "./pages/InboxBell";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
import { IconButton } from "./ui/IconButton";
import { Switch } from "./ui/Switch";
import { Card } from "./ui/Look";
import type { useHandleDrag } from "./useHandleDrag";

/** What the menu can do to a block. */
export interface EditActions {
  first: boolean;
  last: boolean;
  small: boolean;
  onMove: (by: -1 | 1) => void;
  onHide: () => void;
  /** Missing for a block that is already one line. */
  onSmall?: (() => void) | undefined;
}

interface EditingProps extends EditActions {
  id: string;
  name: string;
  why: string;
  drag: ReturnType<typeof useHandleDrag>;
  children: ReactNode;
}

/** One block in edit mode: a compact row (handle, name, menu) over a short, untouchable preview of the block. */
export function Editing({ id, name, why, drag, children, first, last, small, onMove, onHide, onSmall }: EditingProps) {
  const [menu, setMenu] = useState(false);
  const [asked, setAsked] = useState(false);
  const close = () => { setMenu(false); setAsked(false); };
  const act = (f: () => void) => () => { f(); close(); };
  return (
    <div className={drag.dragging === id ? "hm-edit dragging" : "hm-edit"} data-edit-id={id}>
      <div className="hm-row">
        <IconButton {...drag.handle(id)} className="hm-handle" aria-label={`${L("גרירה לשינוי הסדר", "Drag to reorder")}: ${name}`}>⠿</IconButton>
        <b className="hm-grow">{name}{small && <span className="hm-muted"> · {L("קטן", "small")}</span>}</b>
        <IconButton aria-label={`${L("אפשרויות", "Options")}: ${name}`} aria-haspopup="dialog" onClick={() => setMenu(true)}>⋯</IconButton>
      </div>
      <div className="hm-edit-body" data-empty={L("אין כרגע מה להציג", "Nothing to show right now")} inert>{children}</div>
      <Dialog open={menu} onClose={close} title={name}>
        <div className="hm-menu">
          <Button disabled={first} onClick={act(() => onMove(-1))}>{L("העבר למעלה", "Move up")}</Button>
          <Button disabled={last} onClick={act(() => onMove(1))}>{L("העבר למטה", "Move down")}</Button>
          <Button onClick={act(onHide)}>{L("הסתר", "Hide")}</Button>
          {onSmall && <Button aria-pressed={small} onClick={act(onSmall)}>{small ? L("גדול יותר", "Bigger") : L("קטן יותר", "Smaller")}</Button>}
          <Button aria-expanded={asked} onClick={() => setAsked(!asked)}>{L("למה אני רואה את זה?", "Why am I seeing this?")}</Button>
          {asked && <p className="hm-muted">{why}</p>}
        </div>
      </Dialog>
    </div>
  );
}

/** One part that can be put on the screen or taken off it. */
export interface Part {
  id: string;
  name: string;
  on: boolean;
  byDefault: boolean;
  set: (on: boolean) => void;
}

/** The switches for everything the screen can show. */
export function PartSwitches({ parts }: { parts: Part[] }) {
  return (
    <Card className="hm-parts">
      <b>{L("מה מוצג במסך", "What is on the screen")}</b>
      {parts.map((p) => <Switch key={p.id} checked={p.on} defaultChecked={p.byDefault} onChange={p.set} label={p.name} />)}
    </Card>
  );
}
