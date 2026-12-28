/** The start screen: a greeting and the message box; for the phone on the computer, the phone app's home cards first. */
import { Suspense, lazy, useEffect, useState } from "react";
import { HOME_SECTIONS, homeSectionShown, type PermissionMode } from "@kesher/shared";
import { AboutYou, loadUser, type User } from "./AboutYou";
import { useAppMenu } from "./AppMenu";
import { useAppearance } from "./appearance";
import { api, isRemote } from "./api";
import { categoryStyle } from "./category-hue";
import { useChatAttach } from "./ChatAttach";
import { Composer } from "./Composer";
import { HomeNotice } from "./HomeNotice";
import { getAddress, getLocale, he$, t } from "./i18n";
import { createConversation, refreshLibrary, toast, useLibrary } from "./library";
import { expandSlash } from "./SlashMenu";
import { ToolIcon } from "./ToolIcon";
import { Button } from "./ui/Button";
import { SectionHeading } from "./ui/Look";
import { useParts } from "./parts";
import { useModels } from "./useModels";
import { useRole } from "./Welcome";
import { useWebSearch } from "./WebToggle";
import "./home-remote.css";

const HomeLive = lazy(() => import("./HomeLive").then((m) => ({ default: m.HomeLive })));

/** The width from which Home is laid out for a computer (styles.css `.home-wide`); narrower screens keep one column. */
export const WIDE = "(min-width: 761px)";

/**
 * The start screen, like Claude's: a greeting and one big message box in
 * the middle. Writing there starts a new chat with the chosen model.
 *
 * @param props.fresh - "New chat" (`#/new`): only the greeting, the ideas and the message box, ready to type.
 */
export function Home({ fresh = false }: { fresh?: boolean }) {
  const { models } = useModels("chat");
  const voicePart = useParts().on("voice");
  // `#/?ask=…` (Settings → Appearance "say it in words", and other pages) fills the box.
  const [text, setText] = useState(() => new URLSearchParams(location.hash.split("?")[1] ?? "").get("ask") ?? "");
  // Also when the start screen is already open (a starter prompt picked in the welcome).
  useEffect(() => {
    const onHash = () => {
      const ask = new URLSearchParams(location.hash.split("?")[1] ?? "").get("ask");
      if (ask) setText(ask);
    };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);
  const [modelId, setModelId] = useState("");
  // "Fast (CPU) · routes" and "Auto" in the model picker (Roee 04.12: the same top entries as an open chat): one is
  // on at a time, choosing a model clears both; they are set on the chat when it is made.
  const [route, setRoute] = useState<"" | "gate" | "auto">("");
  const [personaId, setPersonaId] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [web, setWeb] = useWebSearch();
  // 👻 Incognito: this chat neither reads nor files memory, and stays out of search (like Claude's incognito chat).
  const [incognito, setIncognito] = useState(false);
  // The approvals mode in the + menu, as in a chat (a new chat's default: edits without asking).
  const [mode, setMode] = useState<PermissionMode>("auto-edit");
  useEffect(() => {
    void api<{ activeModels: Record<string, string> }>("/api/settings").then((s) => setModelId((m) => m || s.activeModels.chat || "")).catch(() => undefined);
  }, []);
  // Her name in the greeting, and the one-time "what should I call you" question while the address is unset.
  const [user, setUser] = useState<User | null>(null);
  useEffect(() => void loadUser().then(setUser), []);
  const [askLater, setAskLater] = useState(() => {
    try {
      return localStorage.getItem("kesher-about-later") === "1";
    } catch {
      return true;
    }
  });
  const hour = new Date().getHours();
  const hello = t(hour < 5 ? "greetNight" : hour < 12 ? "greetMorning" : hour < 18 ? "greetDay" : "greetEvening");
  const greeting = user?.name ? `${hello}, ${user.name}` : hello;
  // The chat is made on the first thing added with + (a file, a project…), or when the message is sent.
  const [draftId, setDraftId] = useState<string>();
  const ensure = async () => {
    if (draftId) return draftId;
    const id = await createConversation({ kind: "chat", ...(modelId ? { modelId } : {}), ...(personaId ? { personaId } : {}), ...(incognito ? { incognito: true } : {}), mode }, { open: false });
    if (id) setDraftId(id);
    return id;
  };
  const attachments = useChatAttach({
    ...(draftId ? { convId: draftId } : {}),
    ensure,
    insert: (txt) => setText((v) => `${v}${v && !v.endsWith("\n") ? "\n" : ""}${txt}`),
    onError: (m) => toast(m),
  });
  const start = async () => {
    const value = expandSlash(text.trim());
    if (!value || busy) return;
    setBusy(true);
    try {
      const id = draftId ?? (await createConversation({ kind: "chat", ...(modelId ? { modelId } : {}), ...(personaId ? { personaId } : {}), ...(incognito ? { incognito: true } : {}), mode }, { open: !fresh }));
      if (!id) return;
      if (route) await api(`/api/conversations/${id}`, { method: "PATCH", body: route === "gate" ? { gate: true, auto: true } : { auto: true, gate: false } }).catch(() => undefined);
      if (draftId) {
        // Made by an attachment: the model or persona may have changed since, and now the chat opens.
        await api(`/api/conversations/${id}`, { method: "PATCH", body: { ...(modelId ? { modelId } : {}), personaId: personaId ?? null } }).catch(() => undefined);
      }
      // From "New chat" the chat takes its place in history: Back returns to where "New chat" was pressed.
      if (fresh) location.replace(`#/c/${id}`);
      else if (draftId) location.hash = `#/c/${id}`;
      await api(`/api/conversations/${id}/messages`, { method: "POST", body: { text: value, ...(web ? { web: true } : {}) } });
      // "@claude-code …" as in an open chat: a task for that agent joins its line.
      if (value.includes("@")) void import("./mention-task").then((m) => m.queueMention(value, [])).catch((e: Error) => toast(e.message));
      void refreshLibrary().catch(() => undefined);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const role = useRole();
  // Under the message box, in the user's order (Settings → Appearance → Start screen).
  const look = useAppearance();
  const homeSections = [...(look.homeOrder ?? []), ...HOME_SECTIONS].filter((x, i, a) => a.indexOf(x) === i && homeSectionShown(look, x));
  const { conversations } = useLibrary();
  const recent = conversations.slice(0, 5);
  // The same pinned tools as every menu (useAppMenu).
  const app = useAppMenu();
  const ideas = role ? role.ideas[getLocale() === "he" ? "he" : "en"] : [t("ideaExe"), t("ideaImage"), t("ideaCode"), t("ideaExplain")];
  const [wide, setWide] = useState(() => matchMedia(WIDE).matches);
  useEffect(() => {
    const media = matchMedia(WIDE);
    const on = () => setWide(media.matches);
    media.addEventListener("change", on);
    return () => media.removeEventListener("change", on);
  }, []);
  const [head, setHead] = useState<HTMLElement | null>(null);
  // Wide: the "what should I call you" question is a button in the header that opens the card (board DesktopRedesignHome).
  const [aboutOpen, setAboutOpen] = useState(false);
  const askAbout = !user?.address && !getAddress() && !askLater;
  const he = getLocale() === "he";
  // The phone on the computer (remote): the phone app's home (board PhoneRedesignHome), with the box under its cards.
  const phone = !wide && isRemote();
  const roomy = wide && !fresh;
  const incognitoChip = (
    <Button className={`model-chip${incognito ? " on" : ""}`} aria-pressed={incognito} disabled={!!draftId} onClick={() => setIncognito(!incognito)} title={he ? "צ'אט בלי זיכרון: לא קורא ולא שומר זיכרון, ולא מופיע בחיפוש" : "Incognito: no memory read or filed, left out of search"}>
      👻{roomy || incognito ? (he ? " בלי זיכרון" : " Incognito") : ""}
    </Button>
  );
  const section = (sec: string) =>
    sec === "ideas" ? (
      <div key="ideas" className="ideas">
        {ideas.map((i) => <Button key={i} onClick={() => setText(i)}>{i}</Button>)}
      </div>
    ) : sec === "recent" ? (
      recent.length > 0 && (
        <nav key="recent" className="home-recent" aria-label={t("recents")}>
          {wide && <h2 className="hm-h">{t("recents")}</h2>}
          {recent.map((c) => <a key={c.id} href={`#/c/${c.id}`} dir="auto">{c.title}</a>)}
        </nav>
      )
    ) : (
      app.pinned.length > 0 && (
        <nav key="pins" className="home-pins" aria-label={t("allTools")}>
          {app.pinned.map((e) => <a key={e.key} href={e.href} className="cat-coded" style={categoryStyle(e.group ?? "", document.documentElement.dataset.light === "1")}><span aria-hidden="true"><ToolIcon href={e.href!} fallback={e.icon} /></span> {e.label}</a>)}
        </nav>
      )
    );
  // Ideas sit under the message box or after the blocks, as the user ordered them; recent chats and tools (when added) after.
  const ideasFirst = homeSections[0] === "ideas";
  // "New chat" writes in the same box as an open chat (no words beside the icons, the ↑ send); the start screen on a
  // computer keeps its labelled row.
  const composer = (
    <Composer
      key="composer"
      {...(fresh ? {} : { className: "home-composer" })}
      value={text}
      onValue={setText}
      onSend={() => void start()}
      attachments={attachments}
      dictate={voicePart}
      rows={fresh ? 2 : wide ? 1 : 3}
      // "New chat" was asked for: ready to type there, on a touch screen too. Elsewhere not on a touch screen: no
      // keyboard opens by itself there, and focusing while the page is first built makes the browser lay it all out.
      autoFocus={fresh || !matchMedia("(pointer: coarse)").matches}
      at={{ members: true, models: models.filter((m) => !m.id.startsWith("agent/")).map((m) => ({ id: m.id, name: m.name || m.id })), onModel: (m) => { setModelId(m); setRoute(""); } }}
      placeholder={fresh ? t("messagePlaceholder") : t("homePlaceholder")}
      aria-label={t("messagePlaceholder")}
      bar={{
        web,
        onWeb: setWeb,
        persona: { value: personaId, onChange: (p) => { setPersonaId(p?.id); if (p?.modelId) setModelId(p.modelId); } },
        model: { models, value: modelId, onChange: (m) => { setModelId(m); setRoute(""); }, auto: { on: route === "auto" || route === "gate", onChange: (on) => setRoute(on ? "auto" : "") }, gate: { on: route === "gate", onChange: (on) => setRoute(on ? "gate" : "") } },
        mode: { value: mode, onChange: (m) => { setMode(m); if (draftId) void api(`/api/conversations/${draftId}`, { method: "PATCH", body: { mode: m } }).catch(() => undefined); } },
        modeInMenu: true,
        ...(!roomy ? { extra: incognitoChip } : {
          labels: true,
          after: incognitoChip,
          send: <Button variant="primary" type="submit" className="send" disabled={!text.trim() || busy}>{t("send")}</Button>,
        }),
        canSend: !!text.trim() && !busy,
      }}
    >
      {attachments.elements}
    </Composer>
  );
  // Shown from the first paint where this device knows no address yet, so the message box does not jump down.
  const about = askAbout && (!wide || aboutOpen) && <AboutYou key="about" compact onDone={() => { setAskLater(true); void loadUser().then(setUser); }} />;
  const live = (
    <Suspense key="live" fallback={null}>
      <HomeLive head={head} phone={phone} />
    </Suspense>
  );
  const shortcuts = (
    <nav key="shortcuts" className="home-shortcuts" aria-label={he ? "קיצורים" : "Shortcuts"}>
      <SectionHeading>{he ? "קיצורים" : "Shortcuts"}</SectionHeading>
      <div>
        <a className="btn" href="#/translate">{he ? "תרגום" : "Translate"}</a>
        <a className="btn" href="#/ideas">{he ? "רעיון" : "Idea"}</a>
      </div>
    </nav>
  );
  if (fresh) {
    return (
      <div className={wide ? "home home-wide home-new" : "home home-new"}>
        <div className="home-head"><h1 className="greeting">{greeting}</h1></div>
        <HomeNotice />
        {section("ideas")}
        {composer}
      </div>
    );
  }
  return (
    <div className={wide ? "home home-wide" : phone ? "home home-remote" : "home"}>
      <div className="home-head">
        <h1 className="greeting">{phone ? "KesherAI" : greeting}</h1>
        {wide && askAbout && <Button className="about-ask" aria-expanded={aboutOpen} onClick={() => setAboutOpen(!aboutOpen)}>{he ? he$("איך לקרוא לך?") : "What should I call you?"}</Button>}
        <span className="hm-head-actions" ref={setHead} />
      </div>
      <HomeNotice />
      {phone ? [live, shortcuts, about, composer] : [about, composer, ideasFirst && section("ideas"), live]}
      {homeSections.filter((x) => x !== "ideas").map(section)}
      {!ideasFirst && homeSections.includes("ideas") && section("ideas")}
    </div>
  );
}
