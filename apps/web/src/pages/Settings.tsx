import { AboutYou } from "../AboutYou";
/**
 * The Settings page: categories on the side (chips on a phone), one search over all of them, and the sections
 * they hold. `SETTINGS_CATS` is the map of what lives where; every section is its own component next to it (GuardSection,
 * NotificationsSection…). Research behind the order: docs/RESEARCH_LOG.md.
 */
import { HelpersSection } from "../settings/HelpersSection";
import { ClaudeWorkSection } from "../settings/ClaudeWorkSection";
import { ActiveModels } from "../settings/ActiveModels";
import { ModelJobsSection } from "../settings/ModelJobsSection";
import { AutoModelSection } from "../settings/AutoModelSection";
import { GoogleDriveSection } from "../settings/GoogleDriveSection";
import { ImportChats } from "../ImportChats";
import { ImportPeopleChats } from "../ImportPeopleChats";
import { OneDriveSection } from "../settings/OneDriveSection";
import { Sync } from "../settings/Sync";
import { ComputersSection } from "../ComputersSection";
import { AppearanceSection } from "../AppearanceSection";
import { ResetSection } from "../ResetSection";
import { TelegramSection } from "../TelegramSection";
import { AccessLogSection, DeviceKeysSection } from "../AccessLogSection";
import { SpeechSection } from "../SpeechSection";
import { AccessibilitySection } from "../Speak";
import { ComputerSection } from "../ComputerSection";
import { GpuSection } from "../GpuSection";
import { GuardSection } from "../GuardSection";
import { ProcessorCard } from "../ProcessorCard";
import { FastModelCard } from "../settings/FastModelCard";
import { HeavyFolderSection } from "../HeavyFolderSection";
import { LightProfileSection } from "../LightProfileSection";
import { ModelTeamSection } from "../settings/ModelTeamSection";
import { BusinessSection, CopilotSection } from "../BusinessSection";
import { openWelcome } from "../Welcome";
import { NotificationsSection } from "../NotificationsSection";
import { McpServerSection } from "../McpServerSection";
import { PhoneTargetsSection } from "../PhoneTargetsSection";
import { BrowserSection, BrowserSitesSection } from "../BrowserSection";
import { ChatChecksSection } from "../ChatChecksSection";
import { CheckpointsSection } from "../CheckpointsSection";
import { DataDriveSection } from "../DataDriveSection";
import { ControlSafetySection } from "../settings/ControlSafetySection";
import { VisionModelsSection } from "../settings/VisionModelsSection";
import { ApiKeysSection } from "../ApiKeysSection";
import { AutoReviewSection, PermissionsSection } from "../settings/PermissionsSection";
import { HuggingFaceTokenSection } from "../settings/HuggingFaceTokenSection";
import { FreeCloudSection } from "../settings/FreeCloudSection";
import { WebFilterSection } from "../settings/WebFilterSection";
import { PrivacySection } from "../settings/PrivacySection";
import { ChatBarSection } from "../ChatBar";
import { NoctaliaSection } from "../settings/NoctaliaSection";
import { VideoEncoderSection } from "../settings/VideoEncoderSection";
import { PhoneSection } from "../settings/PhoneSection";
import { KeyboardSection } from "../settings/KeyboardSection";
import { ConsoleModeSetting } from "./ConsoleMode";
import { TextActionsSection } from "../settings/TextActionsSection";
import { StudySection } from "../settings/StudySection";
import { CloudHubSection } from "../settings/CloudHubSection";
import { TasksSyncSection } from "../settings/TasksSyncSection";
import { TaskInboxSection } from "../settings/TaskInboxSection";
import { ScheduledSection } from "../chat/ScheduledList";
import { TravelSection } from "../settings/TravelSection";
import { Glyph } from "../ui/Glyph";
import { useEffect, useRef, useState } from "react";
import { isRemote } from "../api";
import { getLocale, t } from "../i18n";
import { ChatsAtOnce } from "../ChatsAtOnce";


/**
 * The settings in categories; only the open one is drawn (and asks the computer anything). Ordered from research
 * (Open WebUI 0.11, LM Studio, Msty, Jan; see docs/RESEARCH_LOG.md): everyday choices first, one category per
 * subject (notifications and privacy got their own instead of "General" holding everything), data and reset
 * last, and one search over every setting by its words.
 */
const SETTINGS_CATS: Array<{ id: string; icon: string; en: string; he: string; words: string; render: () => React.ReactNode }> = [
  { id: "general", icon: "⚙", en: "General", he: "כללי", words: "name about you gender address male female שם עלייך פנייה זכר נקבה models per job set up missing download suggested מודל לכל תפקיד הגדר חסר הורד מוצע model models default chat image voice speech microphone read aloud מודל מודלים ברירת מחדל צאט קול דיבור הקראה מיקרופון auto router strengths אוטומטי נתב חוזקות", render: () => <><AboutYou /><ModelJobsSection /><ActiveModels /><AutoModelSection /><SpeechSection /></> },
  { id: "chats", icon: "💬", en: "Chats", he: "צ'אטים", words: "model team translator translation language hebrew english צוות מודלים מתרגם תרגום שפה עברית אנגלית chat buttons bar toolbar show hide steps browser files coach context team group כפתורים צאט סרגל להציג להסתיר שלבים דפדפן קבצים מאמן הקשר צוות", render: () => <><ModelTeamSection /><ChatBarSection /></> },
  { id: "agents", icon: "🤖", en: "Agents", he: "סוכנים", words: "agents sub-agents helpers lead agent lookup research build model swap at once queue steps background antigravity סוכנים סוכן משנה סוכן ראשי חיפוש מחקר בנייה מודל החלפה בבת אחת תור צעדים ברקע", render: () => <><HelpersSection /><ClaudeWorkSection /></> },
  { id: "approvals", icon: "✅", en: "Approvals", he: "אישורים", words: "approvals grants revoke always allow for this chat for 1 hour until I revoke helpers time left permissions אישורים הרשאות בטל לצ'אט הזה לשעה עד שאבטל עוזרים זמן שנשאר", render: () => <PermissionsSection /> },
  { id: "inbox", icon: "📥", en: "Task inbox", he: "תיבת משימות", words: "task inbox kesher-inbox antigravity gemini run daily limit quota branch push agy paths commands busy game editor gpu ai studio תיבת משימות אנטיגרביטי ג׳מיני הפעל מכסה סף יומי ענף דחיפה נתיבים פקודות עסוק משחק עורך כרטיס מסך", render: () => <TaskInboxSection /> },
  { id: "study", icon: "🎓", en: "Study", he: "לימודים", words: "study goal daily streak reminder path duolingo steps מסלול שלבים דולינגו lectures recordings audio delete semester keep student יעד יומי רצף תזכורת לימודים הרצאות הקלטות אודיו מחיקה סמסטר לשמור סטודנט", render: () => <StudySection /> },
  { id: "scheduled", icon: "📅", en: "Scheduled", he: "משימות מתוזמנות", words: "scheduled tasks recurring every morning daily weekly cron repeat pause run now משימות מתוזמנות חוזר כל בוקר יומי שבועי השהיה הרץ עכשיו", render: () => <ScheduledSection /> },
  { id: "travel", icon: "✈", en: "Travel", he: "טיסות ומלונות", words: "travel flights hotels trip price watch alert amadeus duffel shekel exchange rate bank of israel el al israir arkia טיסות מלונות טיול מעקב מחיר התראה שער שקל בנק ישראל אל על ישראייר ארקיע", render: () => <TravelSection /> },
  { id: "notifications", icon: "🔔", en: "Notifications", he: "התראות", words: "notifications phone push ntfy approve deny waiting done התראות פוש אישור דחייה מחכה הסתיים טלפון", render: () => <NotificationsSection /> },
  { id: "appearance", icon: "🎨", en: "Appearance and accessibility", he: "מראה ונגישות", words: "theme dark light colors font size language rtl accessibility contrast motion ערכת נושא כהה בהיר צבעים גופן גודל שפה נגישות ניגודיות תנועה", render: () => <><AppearanceSection /><AccessibilitySection /></> },
  { id: "keyboard", icon: "⌨", en: "Keyboard and helpers", he: "מקלדת ועוזרים", words: "console mode controller handheld ally big picture קונסולה שלט keyboard shortcuts keys hotkey ctrl alt change remap dictation text helper actions buttons game palette מקלדת קיצורים מקשים צירוף שינוי הכתבה עוזר טקסט פעולות כפתורים משחקים", render: () => <><KeyboardSection /><ConsoleModeSetting /><TextActionsSection /></> },
  { id: "computer", icon: "🖥", en: "Computer and graphics card", he: "המחשב וכרטיס המסך", words: "fast cpu model gate quick answer translate מודל מהיר שער תשובה מהירה תרגום install processor temperature reader cpu temp libre hardware monitor קורא טמפרטורת מעבד התקנה חום light profile heavy app game fullscreen פרופיל קל משחק מסך מלא heavy folder bulky data drive storage temp checkpoints כונן נתונים אחסון drive disk space engines move E: כבדים כונן מקום דיסק מנועים העברה video encoder nvenc amf qsv quick sync videotoolbox vaapi x264 export proxy קידוד וידאו מקודד ייצוא noctalia waybar bar linux desktop נוקטליה בר לינוקס parallel chats at once slots context במקביל צאטים שיחות הקשר gpu graphics card vram temperature unload idle minutes ram cpu limit guard performance כרטיס מסך טמפרטורה פריקה לפרוק דקות זיכרון מעבד הגבלה ביצועים עומס", render: () => <><GpuSection /><ChatsAtOnce card /><GuardSection /><ProcessorCard /><FastModelCard /><LightProfileSection /><DataDriveSection /><HeavyFolderSection /><VideoEncoderSection /><NoctaliaSection /></> },
  { id: "privacy", icon: "🛡", en: "Privacy and permissions", he: "פרטיות והרשאות", words: "leak guard never send train training sensitive keys passwords hide redact הגנה מדליפה לעולם לא לשלוח אימון מאמן מידע רגיש מפתחות סיסמאות הסתרה permissions auto review reviewer smart approvals אישורים אוטומטיים בודק always allow approve rules computer control screen mouse access log privacy web search safe search censorship blocked sites onion dark web tor חיפוש סינון צנזורה אתרים חסומים דארק ווב הרשאות תמיד לאשר כללים שליטה במחשב מסך עכבר יומן גישה פרטיות vision models test qwen ui-tars מודל ראייה בדיקת מודלי ראייה", render: () => <><PrivacySection /><AutoReviewSection /><WebFilterSection /><ComputerSection /><VisionModelsSection /></> },
  { id: "phone", icon: "📱", en: "Phone and remote access", he: "טלפון וגישה מרחוק", words: "phone remote anywhere tunnel qr pair device keys tailscale telegram computers start with computer access log טלפון מרחוק מכל מקום מנהרה קוד סריקה מכשירים מפתחות טלגרם מחשבים הפעלה עם המחשב יומן גישה kesher cloud hub relay tasks ענן קשר מרכז משימות google drive sync all devices סנכרון כל המכשירים", render: () => <><PhoneSection /><CloudHubSection /><TasksSyncSection /><DeviceKeysSection /><ComputersSection /><TelegramSection /><AccessLogSection /></> },
  { id: "accounts", icon: "☁", en: "Accounts, backup and data", he: "חשבונות, גיבוי ונתונים", words: "free cloud groq openrouter cloudflare mistral zhipu glm gemini keys ענן חינמי מפתחות hugging face token hf gated models download טוקן הגנה מודלים מוגנים הורדה google drive onedrive sync backup import chats chatgpt claude whatsapp instagram ווטסאפ וואטסאפ אינסטגרם reset delete data גוגל דרייב סנכרון גיבוי ייבוא שיחות איפוס מחיקה נתונים", render: () => <><HuggingFaceTokenSection /><FreeCloudSection /><GoogleDriveSection /><OneDriveSection /><Sync /><ImportChats /><ImportPeopleChats /><ResetSection /></> },
  { id: "business", icon: "🏢", en: "Organisation", he: "ארגון", words: "business organisation copilot team policy ארגון עסקי צוות מדיניות", render: () => <><CopilotSection /><BusinessSection /></> },
  { id: "developers", icon: "🔧", en: "For developers", he: "למפתחים", words: "developer chat checks evals בדיקות צאט mcp server api keys safety sensitive reviewer javascript בטיחות רגיש בודק browser sites אתרים extension phone targets מפתחים שרת מפתחות api תוסף דפדפן", render: () => <><McpServerSection /><PhoneTargetsSection /><ControlSafetySection /><BrowserSitesSection /><BrowserSection /><ChatChecksSection /><CheckpointsSection /><ApiKeysSection />{isRemote() && <section className="card"><p className="muted small">{getLocale() === "he" ? "מפתחות גישה לאפליקציות ומפתח התוסף לדפדפן מוצגים רק במחשב עצמו: הם סודות שפותחים את KesherAI." : "App access keys and the browser extension's key are shown only on the computer itself: they are secrets that open KesherAI."}</p></section>}</> },
];
/** Old links keep working after the reorganisation. */
const MOVED: Record<string, string> = { accessibility: "appearance" };

/**
 * Settings: categories on the side (chips on a phone), `#/settings/<category>`, and a search over all of them.
 *
 * @param props.section - Set when the page is inside the chat's panel: the category to show. The page then ignores
 *   the browser address (that one is the chat's), and the panel keeps the category links.
 */
export function SettingsPage({ section }: { section?: string }) {
  const he = getLocale() === "he";
  const fromHash = () => {
    const id = section ?? (location.hash.replace(/^#\/settings\/?/, "").split(/[/?#]/)[0] || "general");
    return MOVED[id] ?? id;
  };
  const [cat, setCat] = useState(fromHash);
  const [q, setQ] = useState("");
  useEffect(() => {
    if (section) return;
    const on = () => setCat(fromHash());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, [section]);
  const current = SETTINGS_CATS.find((c) => c.id === cat) ?? SETTINGS_CATS[0]!;
  // Every word typed must appear in a category's name or words (Hebrew or English).
  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const found = terms.length ? SETTINGS_CATS.filter((c) => terms.every((w) => `${c.he} ${c.en} ${c.words}`.toLowerCase().includes(w))) : [];
  const filtering = terms.length > 0;
  // While a search runs: hide the controls with no hit, highlight the hit words, and scroll the first match
  // into view and focus it, so the phone's keyboard lands on the setting. The box itself is sticky (CSS)
  // and its input is 16px, so iOS never zooms in and nothing overflows sideways at 390px or 1280px.
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const rows = () => Array.from(body.querySelectorAll<HTMLElement>(".card, .check, label.row, .row"));
    if (!filtering) {
      for (const el of rows()) el.hidden = false;
      for (const m of Array.from(body.querySelectorAll("mark.settings-hit"))) m.replaceWith(document.createTextNode(m.textContent ?? ""));
      return;
    }
    for (const el of rows()) el.hidden = !terms.every((w) => (el.textContent || "").toLowerCase().includes(w));
    const first = rows().find((el) => !el.hidden);
    first?.scrollIntoView({ block: "nearest" });
    (first?.querySelector<HTMLElement>("input, select, button, textarea, a") ?? first)?.focus({ preventScroll: true });
    const rx = new RegExp(terms.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi");
    for (const node of Array.from(body.querySelectorAll<HTMLElement>("h2, h3, label, strong, summary"))) {
      if (node.closest(".settings-search") || (node.closest(".card") as HTMLElement | null)?.hidden) continue;
      const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      const hits: Text[] = [];
      let n: Text | null;
      while ((n = walk.nextNode() as Text | null)) { rx.lastIndex = 0; if (rx.test(n.nodeValue ?? "")) hits.push(n); }
      for (const t of hits) {
        rx.lastIndex = 0;
        const value = t.nodeValue!;
        const frag = document.createDocumentFragment();
        let at = 0;
        for (const m of value.matchAll(rx)) {
          frag.append(value.slice(at, m.index));
          const mark = document.createElement("mark");
          mark.className = "settings-hit";
          mark.textContent = m[0];
          frag.append(mark);
          at = m.index! + m[0].length;
        }
        frag.append(value.slice(at));
        t.replaceWith(frag);
      }
    }
  }, [q, cat]); // eslint-disable-line react-hooks/exhaustive-deps
  const openFound = (id: string) => { setQ(""); setCat(id); };
  return (
    <div className="page settings-page">
      <div className="row"><h1 className="grow">{t("settings")}</h1><button type="button" onClick={openWelcome}>{he ? "הצג את מסך הפתיחה שוב" : "Show the welcome again"}</button></div>
      <div className="settings-search">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={he ? "חיפוש בהגדרות (למשל: פריקה, התראות, טלפון)" : "Search settings (e.g. unload, notifications, phone)"} aria-label={he ? "חיפוש בהגדרות" : "Search settings"} />
        {filtering && (
          <div className="settings-found" role="list">
            {found.length === 0 && (
              <div className="settings-none">
                <p className="muted small">{he ? "לא נמצאה הגדרה כזו. נסו מילה אחרת, או אחת מהבאות:" : "No setting matches. Try another word, or one of these:"}</p>
                <div className="settings-chips">
                  {(he ? ["התראות", "פריקה", "טלפון", "שפה", "מראה"] : ["notifications", "unload", "phone", "language", "theme"]).map((w) => (
                    <button key={w} type="button" className="chip" onClick={() => setQ(w)}>{w}</button>
                  ))}
                </div>
              </div>
            )}
            {found.map((c) => (
              <a key={c.id} role="listitem" href={`#/settings/${c.id}`} onClick={() => openFound(c.id)}>
                <span aria-hidden="true"><Glyph of={c.icon} /></span> {he ? c.he : c.en}
              </a>
            ))}
          </div>
        )}
      </div>
      <div className="settings-layout">
        <nav className="settings-cats" aria-label={t("settings")}>
          {SETTINGS_CATS.map((c) => (
            <a key={c.id} href={`#/settings/${c.id}`} aria-current={c.id === current.id ? "page" : undefined} hidden={filtering && !found.includes(c)}>
              <span aria-hidden="true"><Glyph of={c.icon} /></span> {he ? c.he : c.en}
            </a>
          ))}
        </nav>
        <div className="settings-body" key={current.id} ref={bodyRef}>{current.render()}</div>
      </div>
    </div>
  );
  }



