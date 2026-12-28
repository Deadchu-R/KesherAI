import { Fragment, useEffect, useState } from "react";
import { api, appHome, isRemote } from "./api";
import { useParts } from "./parts";
import { PHONE_TABS, type PhoneTab } from "@kesher/shared";
import { getLocale, he$, t } from "./i18n";
import { useAppearance } from "./appearance";
import { GLYPHS } from "./ui/Glyph";
import { Button } from "./ui/Button";
import { Menu, MenuItem, MenuSeparator } from "./ui/Menu";
import { useAppMenu } from "./AppMenu";
import { ComputersDialog } from "./ComputersMenu";
import { EditMenuDialog, MoreItems } from "./MoreMenu";
import { NEW_CHAT } from "./tabs-state";

/** Line icons for the bar (one stroke weight, like the phone's own). */
const I = {
  chats: <path d="M4 5h16v11H9l-5 4z" />,
  new: <><path d="M12 5v14" /><path d="M5 12h14" /></>,
  tools: <><rect x="4" y="4" width="6.5" height="6.5" rx="1.6" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6" /></>,
  settings: <>{GLYPHS.gear!.map((d) => <path key={d} d={d} />)}</>,
  home: <><path d="M3 11 12 4l9 7" /><path d="M5 10v10h14V10" /></>,
  chat: <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />,
  phone: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
  more: <path d="M4 7h16M4 12h16M4 17h16" />,
  study: <><path d="M2.5 9 12 4.5 21.5 9 12 13.5z" /><path d="M6.5 11v4.5c0 1.4 2.5 2.8 5.5 2.8s5.5-1.4 5.5-2.8V11" /><path d="M21.5 9v5" /></>,
};

let studentRole: Promise<boolean> | undefined;
/** Whether the person chose "Student" on the welcome screen (asked once per page load). */
function useStudent(): boolean {
  const [is, setIs] = useState(false);
  useEffect(() => {
    studentRole ??= api<{ role?: string }>("/api/onboarding").then((o) => (o.role ?? "").split(",").includes("student"), () => false);
    void studentRole.then(setIs);
  }, []);
  return is;
}
const icon = (k: keyof typeof I) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{I[k]}</svg>
);

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What the remote bar's More holds: every entry of the top bar's menu, and Study for students. */
export function RemoteMoreItems({ study, onEdit, onComputers }: { study: boolean; onEdit: () => void; onComputers: () => void }) {
  const app = useAppMenu();
  return (
    <>
      {study && <><MenuItem icon="🎓" href="#/study">{t("studyNav")}</MenuItem><MenuSeparator /></>}
      {/* A narrow screen's list: the computer's name and state are only in the wide menu's card. */}
      <MoreItems app={app} host="" online={null} onEdit={onEdit} onComputers={onComputers} onLocale={() => location.reload()} />
    </>
  );
}

/**
 * The bar when the phone works on the computer (remote): the phone app's own four, Home, Chat, On phone, More.
 * "On phone" is there only inside the app, which is what has a model on the phone.
 */
function RemoteTabs({ hash, study, onChats }: { hash: string; study: boolean; onChats: () => void }) {
  const [edit, setEdit] = useState(false);
  const [computers, setComputers] = useState(false);
  const app = appHome()?.replace(/\/$/, "");
  const home = hash === "#/" || hash === "";
  const label = (k: keyof typeof I, text: string) => <>{icon(k)}<small>{text}</small></>;
  return (
    <>
      <nav className="phone-tabs remote" aria-label="Main">
        {/* The slide-across bar; More is outside it: a menu button has its own press-and-slide. */}
        <div className="tabs-slide" data-slide-bar>
          <a href="#/" className="tab" aria-current={home ? "page" : undefined}>{label("home", L("בית", "Home"))}</a>
          <Button className="tab" onClick={onChats}>{label("chat", L("צ׳אט", "Chat"))}</Button>
          {app && <a href={`${app}/local.html?tab=chat`} className="tab">{label("phone", L("בטלפון", "On phone"))}</a>}
        </div>
        <Menu className="tabs-more" popClassName="tabs-more-pop" triggerClassName={home ? "tab" : "tab on"} aria-label={L("עוד", "More")} trigger={label("more", L("עוד", "More"))}>
          <RemoteMoreItems study={study} onEdit={() => setEdit(true)} onComputers={() => setComputers(true)} />
        </Menu>
      </nav>
      {edit && <EditMenuDialog onClose={() => setEdit(false)} />}
      {computers && <ComputersDialog onClose={() => setComputers(false)} />}
    </>
  );
}

/**
 * The phone's bottom bar (thumb reach, like phone apps): chats, a new chat,
 * all tools, settings. Hidden inside a chat, where the message box is. In remote it is the phone app's bar.
 */
export function PhoneTabs({ hash, onChats }: { hash: string; onChats: () => void }) {
  // The user's order (Settings → Appearance → Phone bar).
  const order = useAppearance().tabsOrder;
  // Students get Study in the bar (when its part is on).
  const student = useStudent();
  const study = useParts().on("study") && student;
  if (hash.startsWith("#/c/") || hash.startsWith("#/p/") || hash === "#/nodes") return null;
  if (appHome() || isRemote()) return <RemoteTabs hash={hash} study={study} onChats={onChats} />;
  const tab = (href: string, k: keyof typeof I, label: string) => (
    <a href={href} className="tab" aria-current={hash === href || (href !== "#/" && hash.startsWith(`${href}/`)) || (href === "#/settings" && hash.startsWith("#/settings")) ? "page" : undefined}>
      {icon(k)}
      <small>{label}</small>
    </a>
  );
  const parts: Record<PhoneTab, React.ReactNode> = {
    chats: (
      <Button key="chats" className="tab" onClick={onChats}>
        {icon("chats")}
        <small>{t("tabChats")}</small>
      </Button>
    ),
    new: <Fragment key="new">{tab(NEW_CHAT, "new", t("tabNew"))}</Fragment>,
    tools: <Fragment key="tools">{tab("#/apps", "tools", t("tabTools"))}</Fragment>,
    settings: <Fragment key="settings">{tab("#/settings", "settings", t("settings"))}</Fragment>,
  };
  return (
    <nav className="phone-tabs" aria-label="Main" data-slide-bar>
      {(order ?? PHONE_TABS).flatMap((k) => (k === "new" && study ? [parts[k], <Fragment key="study">{tab("#/study", "study", t("studyNav"))}</Fragment>] : [parts[k]]))}
    </nav>
  );
}
