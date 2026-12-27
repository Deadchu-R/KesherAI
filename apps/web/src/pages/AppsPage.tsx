import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { PARTS, SHORTCUTS, categorizeTools, shortcutKey } from "@kesher/shared";
import { useKeyboard } from "../keyboard";
import { categoryColor } from "../category-hue";
import { getLocale, t } from "../i18n";
import { NAV_GROUPS, NAV_ICONS, usePins } from "../Sidebar";
import { setParts, useParts } from "../parts";
import { usePluginUi } from "../plugins";
import { toast } from "../library";
import { orderGroups, useAppearance } from "../appearance";
import { ToolIcon } from "../ToolIcon";
import { Glyph } from "../ui/Glyph";
import { useRoleIds } from "../Welcome";
import { RESEARCH_HREF, useResearchWaiting } from "../research-waiting";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";

const pick = <T,>(v: { en: T; he: T }) => (getLocale() === "he" ? v.he : v.en);

/** One line for a page that is not its part's main page (those take the part's own line), or has no part. */
const PAGE_LINES: Record<string, { he: string; en: string }> = {
  "#/canvas": { he: "לוח ציור משותף לך ולמודל: תרשימים, סקיצות ותרשימי זרימה.", en: "A board you and the model both draw on: diagrams, sketches, flowcharts." },
  "#/batch": { he: "אותה פעולה על הרבה תמונות בבת אחת.", en: "The same change on many pictures at once." },
  "#/training": { he: "לימוד סגנון או דמות משלך למודל התמונות (LoRA).", en: "Teach the image model your own style or character (a LoRA)." },
  "#/libraries": { he: "ספריות ידע מוכנות להורדה: תיעוד של מנועים, שפות וכלים.", en: "Ready-made knowledge to download: docs of engines, languages and tools." },
  "#/mini-apps": { he: "אפליקציות קטנות שנבנו בצ'אט: להפעיל, לעדכן, לחזור לגרסה קודמת או להסיר.", en: "Small apps built in chat: run, update, go back a version or uninstall." },
  "#/inbox": { he: "אישורים שמחכים לך, והודעות מהסוכנים.", en: "Approvals waiting for you, and notes from the agents." },
  "#/self-work": { he: "KesherAI עובד לבד על פרויקט קוד, משימה אחרי משימה.", en: "KesherAI works on a code project by itself, task after task." },
  "#/personas": { he: "דמויות עם הוראות, מודל וסגנון משלהן.", en: "Characters with their own instructions, model and style." },
  "#/memory": { he: "מה שהמודלים זוכרים עליך, לקריאה ולעריכה.", en: "What the models remember about you, to read and edit." },
  "#/prompts": { he: "בקשות שמורות לשימוש חוזר, עם פקודת /.", en: "Saved requests to use again, with a / command." },
  "#/task-inbox?research": { he: "בקשות המחקר ל-Gemini: להעתיק, לשלוח באצווה, ולראות מה חזר.", en: "Research prompts for Gemini: copy, send as a batch, and see what came back." },
  "#/browser": { he: "הדפדפן של KesherAI: גלישה, והתחברות לחשבונות. מהטלפון — שליטה חיה בדפדפן של המחשב.", en: "KesherAI's browser: browse and sign in to accounts. From the phone, control the PC's browser live." },
  "#/travel": { he: "טיסות, לינה, סיורים וטיול מקישור, בלי צ'אט: חיפוש בלבד, בלי הזמנה ובלי תשלום.", en: "Flights, stays, tours and a trip from a link, without a chat: search only, no booking and no payment." },
  "#/translate": { he: "תרגום עברית ⇄ אנגלית של כל טקסט, עם המודל הזול שזמין.", en: "Translate any text Hebrew ⇄ English, with the cheapest model available." },
  "#/usage": { he: "כמה השתמשת בכל מודל, ועצות לשימוש טוב יותר.", en: "How much each model was used, and tips for using them better." },
  "#/models": { he: "הורדה, טעינה והשוואה של מודלים לכל סוג עבודה.", en: "Download, load and compare models for every kind of work." },
  "#/connections": { he: "חיבורים (ענן, שרתים, MCP, המכשירים שלך), פלאגינים ומודים, וחלקי KesherAI שפועלים.", en: "Connections (cloud, servers, MCP, your devices), plugins and mods, and which parts of KesherAI are on." },
  "#/plugins": { he: "תוספות שמרחיבות את KesherAI, ושינויי מראה.", en: "Add-ons that extend KesherAI, and changes to its look." },
  "#/parts": { he: "הפעלה וכיבוי של חלקים שלמים, כדי שיישאר רק מה שצריך.", en: "Turn whole parts on and off, to keep only what you need." },
  "#/research": { he: "כל דוחות המחקר שנשמרו מ-Gemini: חיפוש, סיכום וקריאה מלאה.", en: "Every research report saved from Gemini: search, summary and the full text." },
  "#/logs": { he: "כל היומנים במקום אחד: חיפוש, תבניות והסבר עם המודל המקומי.", en: "Every log in one place: search, patterns and Explain with the local model." },
  "#/health": { he: "מצב הזיכרון, הדיסק וכרטיס המסך, ומה אפשר לשחרר.", en: "Memory, disk and graphics card, and what can be freed." },
  "#/companion": { he: "תוכנה קטנה במחשב שפותחת, מתקנת ומעדכנת את KesherAI, גם כשהוא סגור.", en: "A small PC program that opens, repairs and updates KesherAI, even when it is closed." },
  "#/remote": { he: "לראות ולהפעיל את המחשב הזה מהטלפון.", en: "See and use this computer from the phone." },
  "#/updates": { he: "הגרסה המותקנת, מה חדש, והתקנת עדכון.", en: "The installed version, what is new, and installing an update." },
  "#/settings": { he: "כל ההגדרות, מסודרות לפי נושא.", en: "Every setting, by subject." },
};

/** The page's own width (not the window's: the page also lives in the chat's side panel) from which it is the computer's four-column list. */
const WIDE_PX = 860;

/** @returns A ref for the page and whether it is wide enough for the four columns. */
function useWidePage() {
  const ref = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWide(el.parentElement!.clientWidth >= WIDE_PX);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el.parentElement!);
    return () => ro.disconnect();
  }, []);
  return [ref, wide] as const;
}

/** The keys that work on the computer, with the user's own combinations (none when shortcuts are turned off). */
function ShortcutsCard() {
  const { shortcuts, off } = useKeyboard();
  const he = getLocale() === "he";
  const mac = /Mac/.test(navigator.platform);
  const rows: Array<[string, string]> = [
    ...(off ? [] : SHORTCUTS.filter((s) => s.scope === "app").map((s): [string, string] => [shortcutKey(s.id, shortcuts, mac) ?? "", he ? s.he : s.en]).filter(([k]) => k)),
    ["Ctrl+Tab", he ? "הלשונית הבאה" : "Next tab"],
    ["Ctrl+1…9", he ? "לשונית לפי מספר" : "Tab by number"],
    ["Esc", he ? "ניקוי החיפוש" : "Clear the search"],
  ];
  return (
    <section className="apps-keys">
      <h2>{he ? "קיצורי מקלדת" : "Keyboard shortcuts"}</h2>
      {rows.map(([key, what]) => (
        <span key={key}><kbd dir="ltr">{key}</kbd> {what}</span>
      ))}
    </section>
  );
}

/**
 * All tools, like a launcher (Raycast's, a phone's app library): every page
 * in its category with an icon and one line, a star to pin it to the sidebar,
 * and parts that are off shown greyed with "Turn on". The categories match
 * the welcome's roles: the picked roles' categories come first, the others
 * wait behind "Show all" (a search always looks everywhere). Nothing is removed.
 * On a wide page it is instead every screen in the menu's four groups (their order and hiding from
 * Settings → Appearance), one short row each, with the keyboard shortcuts under them.
 */
export function AppsPage() {
  const waiting = useResearchWaiting();
  const [q, setQ] = useState("");
  const [pins, togglePin] = usePins();
  const { parts } = useParts();
  const { pages } = usePluginUi();
  const look = useAppearance();
  const roles = useRoleIds();
  const [all, setAll] = useState(false);
  const [page, wide] = useWidePage();
  const partOf = (href: string) => parts.find((p) => p.pages.some((x) => href === x || href.startsWith(`${x}/`))) ?? parts.find((p) => p.plugin && href.startsWith(`#/p/${p.plugin}/`));
  const query = q.trim().toLowerCase();
  // Every page once (the user's hidden menu groups stay hidden here too), plugin pages included.
  const items = [
    ...orderGroups(NAV_GROUPS, look).flatMap((g) => g.items.map(([href, key]) => {
      const part = partOf(href);
      // The part's line only on its main page; its other pages (and pages with no part) have their own.
      const line = PAGE_LINES[href];
      return { href, label: t(key), icon: NAV_ICONS[href] ?? "•", desc: line ? pick(line) : part && part.pages[0] === href ? pick(part.description) : "", part };
    })),
    ...pages.map((p) => {
      const href = `#/p/${p.pluginId}/${p.id}`;
      const part = partOf(href);
      return { href, label: p.title, icon: p.icon ?? "🧷", desc: part ? pick(part.description) : "", part };
    }),
  ];
  const byHref = new Map(items.map((i) => [i.href, i]));
  const found = (i: { label: string; desc: string }) => !query || `${i.label} ${i.desc}`.toLowerCase().includes(query);
  const menu = orderGroups(NAV_GROUPS, look);
  // Plugin pages sit with "create", as in the side menu (the first group when that one is hidden).
  const pluginsIn = menu.some((g) => g.id === "create") ? "create" : menu[0]?.id;
  const columns = menu
    .map((g) => ({
      id: g.id,
      icon: g.icon,
      label: t(g.label),
      items: [...g.items.map(([h]) => byHref.get(h)!), ...(g.id === pluginsIn ? items.filter((i) => i.href.startsWith("#/p/")) : [])].filter(found),
    }))
    .filter((g) => g.items.length);
  const cats = categorizeTools(items.map((i) => i.href), roles);
  const hiddenCats = query || all ? 0 : cats.filter((c) => !c.first).length;
  const groups = cats
    .filter((c) => query || all || c.first)
    .map((c) => ({ id: c.id, icon: c.icon, label: pick(c.title), items: c.pages.map((h) => byHref.get(h)!).filter(found) }))
    .filter((g) => g.items.length);
  // Parts with no page of their own (video, voice, browser) are listed too, so they can be turned on here.
  const background = PARTS.filter((p) => !p.pages.length && !p.plugin).map((p) => parts.find((x) => x.id === p.id)).filter((p): p is NonNullable<typeof p> => !!p);

  const turnOn = async (id: string) => {
    try {
      await setParts({ parts: { [id]: true } });
    } catch (e) {
      toast((e as Error).message);
    }
  };

  /** A tool's one button: "Turn on" for a part that is off, else the pin. */
  const action = (i: (typeof items)[number]) => {
    const pinned = pins.includes(i.href);
    return i.part && !i.part.on ? (
      <Button type="button" className="app-tile-on" onClick={() => void turnOn(i.part!.id)}>{t("toolTurnOn")}</Button>
    ) : (
      <IconButton className={`app-tile-pin${pinned ? " on" : ""}`} aria-pressed={pinned} title={pinned ? t("unpinTool") : t("pinTool")} aria-label={pinned ? t("unpinTool") : t("pinTool")} onClick={() => togglePin(i.href)}>{pinned ? "★" : "☆"}</IconButton>
    );
  };
  const name = (i: (typeof items)[number]) => (
    <b>{i.label}{i.href === RESEARCH_HREF && waiting > 0 && <span className="nav-count" aria-label={getLocale() === "he" ? `${waiting} מחקרים מחכים ל-Gemini` : `${waiting} prompts waiting for Gemini`}>{waiting}</span>}</b>
  );
  const search = <input className="apps-search" type="search" dir="auto" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setQ("")} placeholder={t("toolsSearch")} aria-label={t("toolsSearch")} />;

  return (
    <div ref={page} className={`page apps-page${wide ? " wide" : ""}`}>
      {wide ? (
        <>
          <header className="apps-head">
            <h1>{t("allTools")}</h1>
            <p className="muted">{getLocale() === "he" ? "כל המסכים, בקבוצות של התפריט. הסדר וההסתרה לפי הגדרות ← מראה." : "Every screen, in the menu's groups. Order and hiding follow Settings → Appearance."}</p>
            {search}
          </header>
          <div className="apps-columns">
            {columns.map((g) => (
              <section key={g.id} className="apps-column">
                <h2><Glyph of={g.icon} /> {g.label} · {g.items.length}</h2>
                <ul>
                  {g.items.map((i) => {
                    const off = i.part && !i.part.on;
                    return (
                      <li key={i.href} className={off ? "off" : undefined}>
                        <a href={off ? undefined : i.href} title={i.desc || undefined} aria-disabled={off || undefined}>
                          <span className="apps-row-icon" aria-hidden="true"><ToolIcon href={i.href} fallback={i.icon} /></span>
                          {name(i)}
                        </a>
                        {action(i)}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
          <ShortcutsCard />
        </>
      ) : (
        <>
          <h1>{t("allTools")}</h1>
          <p className="muted">{t("toolsIntro")}</p>
          {search}
        </>
      )}
      {!wide && groups.map((g) => (
        <section key={g.id} className="apps-group cat-coded" style={{ "--cat": categoryColor(g.id, document.documentElement.dataset.light === "1") } as CSSProperties}>
          <h2><Glyph of={g.icon} /> {g.label}</h2>
          <div className="apps-grid">
            {g.items.map((i) => {
              const off = i.part && !i.part.on;
              return (
                <div key={i.href} className={`app-tile${off ? " off" : ""}`}>
                  <a href={off ? undefined : i.href} className="app-tile-main" aria-disabled={off || undefined} onClick={(e) => off && e.preventDefault()}>
                    <span className="app-tile-icon" aria-hidden="true"><ToolIcon href={i.href} fallback={i.icon} /></span>
                    <span className="app-tile-text">
                      {name(i)}
                      {i.desc && <small>{i.desc}</small>}
                    </span>
                  </a>
                  {action(i)}
                </div>
              );
            })}
          </div>
        </section>
      ))}
      {!wide && (hiddenCats > 0 || (all && !query && cats.some((c) => !c.first))) && (
        <Button className="apps-show-all" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? (getLocale() === "he" ? "הצג רק את שלי" : "Show only mine") : getLocale() === "he" ? `הצג הכל (עוד ${hiddenCats} קטגוריות)` : `Show all (${hiddenCats} more categories)`}
        </Button>
      )}
      {!q.trim() && background.length > 0 && (
        <section className="apps-group">
          <h2>⚡ {getLocale() === "he" ? "יכולות בצ'אט" : "In your chats"}</h2>
          <div className="apps-grid">
            {background.map((p) => (
              <div key={p.id} className={`app-tile${p.on ? "" : " off"}`}>
                <span className="app-tile-main">
                  <span className="app-tile-icon" aria-hidden="true">{p.icon}</span>
                  <span className="app-tile-text">
                    <b>{pick(p.title)}</b>
                    <small>{pick(p.description)}</small>
                  </span>
                </span>
                {!p.on && <Button type="button" className="app-tile-on" onClick={() => void turnOn(p.id)}>{t("toolTurnOn")}</Button>}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
