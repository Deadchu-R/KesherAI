/**
 * The ☰ menu's entries. A wide screen lays them out in titled groups of cards with the computer's state (design board
 * DesktopRedesignMore); a narrow one keeps the plain list.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { AppMenu, MenuEntry } from "./AppMenu";
import { api, appHome, disconnectComputer, isRemote } from "./api";
import { categoryStyle } from "./category-hue";
import { canChooseView, computerView, setViewChoice, viewChoice } from "./desktop-view";
import { getLocale, he$, switchLocale, t } from "./i18n";
import { LeadBadge } from "./LeadBadge";
import { desktop } from "./library";
import { useNewVersion } from "./new-version";
import { reconnect } from "./Reconnect";
import { SidebarEdit } from "./SidebarEdit";
import { Dialog } from "./ui/Dialog";
import { Card } from "./ui/Look";
import { MenuItem, MenuSeparator } from "./ui/Menu";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Whether the ☰ menu has room for its three columns. */
export const wideMenu = (): boolean => matchMedia("(min-width: 761px)").matches;

/** "Edit the menu" over the whole screen, at the page's root; Escape and the phone's Back button close it. */
export function EditMenuDialog({ onClose }: { onClose: () => void }) {
  // The latest onClose, so the effect runs once (a new history entry per render would pile up).
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    history.pushState({ kesherDialog: true }, "");
    const back = () => close.current();
    addEventListener("popstate", back);
    return () => {
      removeEventListener("popstate", back);
      if ((history.state as { kesherDialog?: boolean } | null)?.kesherDialog) history.back();
    };
  }, []);
  return createPortal(
    <Dialog open bare title={L("עריכת התפריט", "Edit the menu")} onClose={onClose} backdropClassName="dialog-backdrop side-edit-backdrop" className="dialog card side-edit-dialog" boxProps={{ onClick: (e) => e.stopPropagation() }}>
      <SidebarEdit onDone={onClose} />
    </Dialog>,
    document.body,
  );
}

/** A titled card of rows (one column block of the wide menu). */
function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="more-group" role="group" aria-label={title}>
      <div className="hm-h" aria-hidden="true">{title}</div>
      <Card className="more-list">{children}</Card>
    </div>
  );
}

interface PcStatus { cards: Array<{ temp: number; util: number }>; model: string | null }

/** The computer's name, graphics card and loaded model, read when the menu opens. */
function ComputerCard({ name, online }: { name: string; online: boolean | null }) {
  const [st, setSt] = useState<PcStatus | null>(null);
  useEffect(() => {
    void api<PcStatus>("/api/pc-status").then(setSt, () => undefined);
  }, []);
  const gpu = st?.cards?.[0];
  return (
    <Card tone={online === false ? "bad" : "good"} className="more-computer" role="presentation">
      <b dir="auto">{name}</b>
      {gpu && <span className="hm-muted">{L("כרטיס מסך", "Graphics card")} <bdi dir="ltr">{Math.round(gpu.util)}% · {Math.round(gpu.temp)}°C</bdi></span>}
      {st && <span className="hm-muted" dir="auto">{st.model ?? L("אין מודל טעון", "No model loaded")}</span>}
    </Card>
  );
}

/**
 * @param props.app - The shared menu's entries (useAppMenu).
 * @param props.host - The computer's name.
 * @param props.online - Whether the server answers.
 * @param props.onEdit - Opens "Edit the menu".
 * @param props.onComputers - Opens the Computers dialog.
 * @param props.onLocale - Called after the language changes.
 */
export function MoreItems({ app, host, online, onEdit, onComputers, onLocale }: { app: AppMenu; host: string; online: boolean | null; onEdit: () => void; onComputers: () => void; onLocale: () => void }) {
  const wide = wideMenu();
  const newVersion = useNewVersion();
  const away = Boolean(appHome()) || isRemote();
  const entry = (e: MenuEntry) => (
    <MenuItem key={e.key} icon={e.icon} {...(e.tool ? { className: "cat-coded", style: categoryStyle(e.group ?? "", document.documentElement.dataset.light === "1") } : {})} {...(e.run ? { onSelect: e.run } : { href: e.href! })}>{e.label}{e.external ? " ↗" : ""}{e.href === "#/lead" && <LeadBadge />}</MenuItem>
  );
  const edit = <MenuItem icon="✏" onSelect={onEdit}>{L("עריכת התפריט", "Edit the menu")}</MenuItem>;
  const settings = <MenuItem icon="⚙" href="#/settings">{away ? L("הגדרות המחשב", "PC settings") : t("settings")}</MenuItem>;
  const health = (away || wide) && <MenuItem icon="❤" href="#/health">{L("בריאות", "Health")}</MenuItem>;
  const view = (
    <>
      <MenuItem icon="🌐" onSelect={() => { void switchLocale(getLocale() === "he" ? "en" : "he").then(onLocale); }}>{t("language")}</MenuItem>
      {/* A phone: the computer's layout (on by itself while a mouse is connected), or back to the phone's. */}
      {canChooseView() && <MenuItem icon={computerView() ? "📱" : "🖥"} onSelect={() => setViewChoice(computerView() ? "phone" : "computer")}>{computerView() ? L("תצוגת טלפון", "Phone view") : L("תצוגת מחשב", "Computer view")}</MenuItem>}
      {canChooseView() && viewChoice() !== "auto" && <MenuItem icon="🖱" onSelect={() => setViewChoice("auto")}>{L("לפי העכבר (אוטומטי)", "By the mouse (automatic)")}</MenuItem>}
    </>
  );
  const computer = (
    <>
      <MenuItem icon="⟳" href="#/updates" {...(wide && newVersion ? { end: newVersion } : {})}>{t("checkUpdates")}</MenuItem>
      <MenuItem icon="↻" onSelect={() => void reconnect({ restart: true })}>{t("restartComputerApp")}</MenuItem>
      <MenuItem icon="💻" onSelect={onComputers}>{L("מחשבים", "Computers")}</MenuItem>
      {appHome() && <MenuItem icon="⇄" href={`${appHome()!.replace(/\/$/, "")}/?switch=1`}>{t("switchComputer")}</MenuItem>}
      {desktop()?.connectComputer && !isRemote() && <MenuItem icon="🔗" href="#/settings/phone">{L("התחבר למחשב אחר", "Connect to another computer")}</MenuItem>}
      {away && <MenuItem icon="⏏" danger onSelect={() => { if (confirm(t("disconnectSure"))) disconnectComputer(); }}>{t("disconnectComputer")}</MenuItem>}
    </>
  );
  if (!wide)
    return (
      <>
        {/* The same entries as the sidebar (useAppMenu): main actions, pinned tools, shortcuts. */}
        {[app.main, app.pinned, app.shortcuts].filter((part) => part.length).map((part, i) => (
          <div key={i} className="kmenu-part">
            {i > 0 && <MenuSeparator />}
            {part.map(entry)}
          </div>
        ))}
        <MenuSeparator />
        {edit}
        {settings}
        {health}
        <MenuSeparator />
        {view}
        {computer}
      </>
    );
  return (
    <>
      <div className="more-col">
        <Group title={L("התחלה", "Start")}>{app.main.map(entry)}</Group>
        {app.pinned.length > 0 && <Group title={L("כלים נעוצים", "Pinned tools")}>{app.pinned.map(entry)}</Group>}
      </div>
      <div className="more-col">
        <Group title={L("קיצורי דרך", "Shortcuts")}>{app.shortcuts.map(entry)}{edit}</Group>
        <Group title={L("תצוגה ושפה", "View and language")}>{settings}{view}</Group>
      </div>
      <div className="more-col">
        <div role="group" aria-label={L("המחשב", "The computer")}>
          <div className="hm-h" aria-hidden="true">{L("המחשב", "The computer")}</div>
          <ComputerCard name={host || location.hostname} online={online} />
          <Card className="more-list">{health}{computer}</Card>
        </div>
      </div>
    </>
  );
}
