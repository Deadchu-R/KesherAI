/**
 * The Home screen's live half (design boards HomeCalm and PersonalHome): what runs now in one line, what waits for you,
 * and one strip for the computer and today, in this calm default order; other blocks are added in edit mode, which also
 * orders, hides and shrinks them. Its own chunk; nothing here needs a model.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { HOME_SECTIONS, homeSectionSet, homeSectionShown, type Appearance, type HomeSection } from "@kesher/shared";
import { isRemote } from "./api";
import { toast, useLibrary } from "./library";
import { L } from "./pages/InboxBell";
import { useParts } from "./parts";
import { saveAppearance, useAppearance } from "./appearance";
import { HomeNeeds, useNeeds } from "./HomeNeeds";
import { TOOL_BLOCKS } from "./HomeToolBlocks";
import { compact, isShown, loadLayout, moved, PRESETS, resized, saveLayout, shownAs, sorted, started, type HomeLayout, type LayoutBlock } from "./home-layout";
import { dismiss, loadDismissed, loadUses, suggestion, used } from "./home-suggest";
import { RunningLine, useHomeLive, useRunning } from "./HomeRunning";
import { HomeStrip, PcCard } from "./HomeStrip";
import { ContinueBlock, NowBlock } from "./HomeNow";
import { Editing, PartSwitches, type Part } from "./HomeEdit";
import { useHandleDrag } from "./useHandleDrag";
import { useToday } from "./HomeToday";
import { Card } from "./ui/Look";
import { Button } from "./ui/Button";

/** One block of the screen. */
interface Block extends LayoutBlock {
  title: [string, string];
  why: [string, string];
  canShrink?: boolean | undefined;
  node: (small: boolean) => ReactNode;
}

const SECTION_NAMES: Record<HomeSection, [string, string]> = { ideas: ["הצעות להתחלה", "Starter ideas"], recent: ["שיחות אחרונות", "Recent chats"], pins: ["כלים נעוצים", "Pinned tools"] };

/** How the phone reaches the computer, by the address it opened. */
function routeWords(host: string): string {
  if (host.endsWith(".ts.net")) return "Tailscale";
  return /^(localhost$|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|\.local$/.test(host) ? L("ברשת הביתית", "home network") : L("דרך האינטרנט", "over the internet");
}

/** A new user's first screen: pick what it is for, or leave it empty. Shown until answered. */
function EmptyStart({ calendar, onPick, onSkip }: { calendar: boolean; onPick: (layout: HomeLayout) => void; onSkip: () => void }) {
  const [picked, setPicked] = useState<string>();
  const preset = PRESETS.find((p) => p.id === picked);
  return (
    <Card className="hm-start">
      <b className="hm-title">{L("למה המסך הזה ישמש אותך?", "What do you need here?")}</b>
      <p className="hm-muted">{L("אפשר לשנות בכל רגע. שום דבר לא זז בלי שאמרת.", "You can change this any time. Nothing moves without your yes.")}</p>
      <div className="hm-chips">
        {PRESETS.map((p) => <Button key={p.id} className="hm-chip" aria-pressed={picked === p.id} onClick={() => setPicked(p.id)}>{L(...p.title)}</Button>)}
      </div>
      <div className="hm-row">
        <Button variant="primary" disabled={!preset} onClick={() => preset && onPick(preset.layout)}>{L("בנה לי מסך", "Build my screen")}</Button>
        <Button onClick={onSkip}>{L("דלג, להתחיל ריק", "Skip, start empty")}</Button>
        {!calendar && <a className="hm-muted" href="#/settings">{L("חיבור יומן", "Connect a calendar")}</a>}
      </div>
    </Card>
  );
}

/** The one question: move a block the user keeps opening to the top. */
function Suggest({ name, onYes, onNo }: { name: string; onYes: () => void; onNo: () => void }) {
  return (
    <div className="hm-line hm-suggest">
      <span className="hm-grow">{L(`פותחים את "${name}" הרבה בשעה הזאת. להציג ראשון?`, `You often open "${name}" at this time. Show it first?`)}</span>
      <Button onClick={onYes}>{L("כן", "Yes")}</Button>
      <Button variant="quiet" onClick={onNo}>{L("לא", "No")}</Button>
    </div>
  );
}

/**
 * The personal blocks under the Home's message box, in the user's saved order, else the calm default.
 *
 * @param props - `head`, the header's place for "Edit screen" and the connection pill; `phone`, the phone on the
 * computer: the computer's card first and each waiting thing as a card.
 */
export function HomeLive({ head, phone }: { head?: HTMLElement | null; phone?: boolean }) {
  const [live, refresh] = useHomeLive();
  const running = useRunning(live, refresh);
  const { needs, withClaude, refresh: refreshNeeds } = useNeeds();
  const { on } = useParts();
  const look = useAppearance();
  const [layout, setLayout] = useState(loadLayout);
  // Edit mode's copies: nothing is saved until Done.
  const [draft, setDraft] = useState<HomeLayout | null>(null);
  const [sections, setSections] = useState<Pick<Appearance, "homeHide" | "homeShow">>({});
  const [asked, setAsked] = useState(started);
  const [dismissed, setDismissed] = useState(loadDismissed);
  const schedule = useToday();
  const { conversations } = useLibrary();
  const again = () => { refreshNeeds(); refresh(); };
  const current = draft ?? layout;
  const hidden = current?.hidden ?? [];
  const blocks: Block[] = [
    { id: "suggest", optIn: true, title: ["הצעות לסידור", "Layout suggestions"], why: ["שאלה אחת כשפותחים את אותו בלוק שוב ושוב. שום דבר לא זז בלי כן.", "One question when you keep opening the same block. Nothing moves without your yes."], node: () => null },
    { id: "now", optIn: true, canShrink: true, title: ["עכשיו", "Now"], why: ["הדבר הכי שימושי עכשיו: מה שמחכה לך, ואחריו הפריט הבא היום.", "The most useful thing now: what waits for you, then today's next item."], node: (small) => <NowBlock needs={needs} next={schedule?.today.find((r) => (r.at ?? 0) > Date.now())} refresh={again} small={small} /> },
    { id: "running", title: ["רץ עכשיו", "Running now"], why: ["כי משהו רץ במחשב; כשלא רץ כלום השורה נעלמת.", "Because something runs on the computer; the line goes away when nothing does."], node: () => <RunningLine items={running} /> },
    { id: "needs", canShrink: true, title: ["מחכה לך", "Waiting for you"], why: ["כי סוכנים ושיחות מחכים לתשובה שלך.", "Because agents and chats wait for your answer."], node: (small) => <HomeNeeds needs={needs} withClaude={withClaude} refresh={again} {...(phone ? { cards: true, top: 2 } : {})} {...(small ? { top: 1 } : {})} /> },
    { id: "today", ids: ["today", "computer"], title: ["מחשב והיום", "PC and today"], why: ["מצב המחשב ולוח הזמנים של היום בשורה אחת, שנפתחת כשרוצים.", "The computer's state and today's schedule in one line, opened when you want."], node: () => <HomeStrip live={live} schedule={schedule} pc={!phone && !hidden.includes("computer")} today={!hidden.includes("today")} /> },
    { id: "continue", optIn: true, canShrink: true, title: ["המשך מאיפה שעצרת", "Continue"], why: ["המקומות שעבדת בהם לאחרונה.", "Where you worked last."], node: (small) => <ContinueBlock small={small} /> },
    ...TOOL_BLOCKS.filter((t) => !t.part || on(t.part)).map((t): Block => ({ id: t.id, optIn: true, canShrink: true, title: t.title, why: t.why, node: (small) => <t.Block small={small} /> })),
  ];
  const all = sorted(blocks, current?.order.length ? current : null);
  const shown = all.filter((b) => isShown(b, current));
  const ids = shown.map((b) => b.id);
  const drag = useHandleDrag(ids, (order) => setDraft((d) => d && { ...d, order }), true);
  // Entering edit mode brings the list into view (on the phone it starts under the message box).
  const bar = useRef<HTMLDivElement>(null);
  const editing = !!draft;
  useEffect(() => {
    if (editing) bar.current?.scrollIntoView({ block: "start" });
  }, [editing]);
  const save = (next: HomeLayout | null) => {
    saveLayout(next && compact(next));
    setLayout(next && compact(next));
    setDraft(null);
    setAsked(true);
  };
  const edit = () => {
    setSections({ homeHide: look.homeHide ?? [], homeShow: look.homeShow ?? [] });
    setDraft(layout ?? { order: [], hidden: [] });
  };
  const done = () => {
    if (!draft) return;
    const changed = HOME_SECTIONS.some((s) => homeSectionShown({ ...look, ...sections }, s) !== homeSectionShown(look, s));
    if (changed) void saveAppearance({ ...look, ...sections }).catch((e: Error) => toast(e.message));
    save(draft);
  };
  const parts: Part[] = draft ? [
    ...all.map((b) => ({ id: b.id, name: L(...b.title), on: isShown(b, draft), byDefault: !b.optIn, set: (v: boolean) => setDraft(shownAs(draft, b, v)) })),
    ...HOME_SECTIONS.map((s) => ({ id: s, name: L(...SECTION_NAMES[s]), on: homeSectionShown({ ...look, ...sections }, s), byDefault: s === "ideas", set: (v: boolean) => setSections(homeSectionSet({ ...look, ...sections }, s, v)) })),
  ] : [];
  const suggestOn = !draft && ids.includes("suggest");
  const offered = suggestOn ? suggestion(loadUses(), ids.filter((i) => i !== "suggest"), dismissed, Date.now()) : undefined;
  const offer = blocks.find((b) => b.id === offered);
  const fresh = !asked && !layout && !!schedule && !schedule.today.length && !needs.length && !running.length && !conversations.length;
  const show = (b: Block, i: number) => {
    const small = !!current?.small?.includes(b.id);
    if (!draft) return <div key={b.id} className="hm-block" onClickCapture={() => used(b.id)}>{b.node(small)}</div>;
    return (
      <Editing key={b.id} id={b.id} name={L(...b.title)} why={L(...b.why)} drag={drag} first={i === 0} last={i === shown.length - 1} small={small}
        onMove={(by) => setDraft({ ...draft, order: moved(ids, ids, b.id, by) })}
        onHide={() => setDraft(shownAs(draft, b, false))}
        onSmall={b.canShrink ? () => setDraft(resized(draft, b.id)) : undefined}>
        {b.node(small)}
      </Editing>
    );
  };
  return (
    <div className="home-cols home-live">
      {head && createPortal(
        <>
          {!!live.pc && <span className={phone ? "pill good" : "pill good hm-wide-only"}>● {L("מחובר", "Connected")}{phone ? ` · ${routeWords(location.hostname)}` : isRemote() ? "" : ` · ${L("המחשב הזה", "this computer")}`}</span>}
          {!draft && <Button variant="quiet" className="hm-edit-open" onClick={edit}>{L("עריכת מסך", "Edit screen")}</Button>}
        </>, head)}
      <section>
        {draft && (
          <div className="hm-bar" ref={bar}>
            <span className="hm-muted hm-grow">{L("גוררים את ⠿ לשינוי הסדר. שום דבר לא נשמר עד סיום.", "Drag ⠿ to reorder. Nothing is saved until Done.")}</span>
            <Button onClick={() => { setDraft({ order: [], hidden: [] }); setSections({ homeHide: [], homeShow: [] }); }}>{L("איפוס", "Reset")}</Button>
            <Button onClick={() => setDraft(null)}>{L("ביטול", "Cancel")}</Button>
            <Button variant="primary" onClick={done}>{L("סיום", "Done")}</Button>
          </div>
        )}
        {fresh && !draft && <EmptyStart calendar={schedule.calendar} onPick={save} onSkip={() => { saveLayout(null); setAsked(true); }} />}
        {offer && <Suggest name={L(...offer.title)} onYes={() => save({ ...(layout ?? { order: [], hidden: [] }), order: [offer.id, ...ids.filter((i) => i !== offer.id)] })} onNo={() => { dismiss(offer.id); setDismissed(loadDismissed()); }} />}
        {phone && !draft && !hidden.includes("computer") && <PcCard live={live} />}
        {shown.map(show)}
        {draft && <PartSwitches parts={parts} />}
      </section>
    </div>
  );
}
