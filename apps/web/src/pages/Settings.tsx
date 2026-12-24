import { AboutYou } from "../AboutYou";
/**
 * The Settings page: categories on the side (chips on a phone), one search over all of them, and the sections
 * they hold. `SETTINGS_CATS` is the map of what lives where; every section is its own component next to it (GuardSection,
 * NotificationsSection…). Research behind the order: docs/RESEARCH_LOG.md.
 */
import { categoryStyle } from "../category-hue";
import { ActiveModels } from "../settings/ActiveModels";
import { ModelJobsSection } from "../settings/ModelJobsSection";
import { AutoModelSection } from "../settings/AutoModelSection";
import { SpeechSection } from "../SpeechSection";
import { openWelcome } from "../Welcome";
import { Glyph } from "../ui/Glyph";
import { lazy, Suspense, useEffect, useState } from "react";
import { isRemote } from "../api";
import { getLocale, t } from "../i18n";

// Start all of a category's section imports together when React renders it.
const ChatsSettings = lazy(async () => {
  const [
    { ModelTeamSection },
    { ChatBarSection },
  ] = await Promise.all([
    import("../settings/ModelTeamSection"),
    import("../ChatBar"),
  ]);
  return { default: function ChatsSettings() { return <><ModelTeamSection /><ChatBarSection /></>; } };
});
const AgentsSettings = lazy(async () => {
  const [
    { HelpersSection },
    { ClaudeWorkSection },
  ] = await Promise.all([
    import("../settings/HelpersSection"),
    import("../settings/ClaudeWorkSection"),
  ]);
  return { default: function AgentsSettings() { return <><HelpersSection /><ClaudeWorkSection /></>; } };
});
const ApprovalsSettings = lazy(() => import("../settings/PermissionsSection").then((m) => ({ default: m.PermissionsSection })));
const InboxSettings = lazy(async () => {
  const [
    { TaskInboxSection },
    { StepPermissionsSettings },
  ] = await Promise.all([
    import("../settings/TaskInboxSection"),
    import("../settings/StepPermissionsSurface"),
  ]);
  return { default: function InboxSettings() { return <><TaskInboxSection /><StepPermissionsSettings /></>; } };
});
const StudySettings = lazy(() => import("../settings/StudySection").then((m) => ({ default: m.StudySection })));
const ScheduledSettings = lazy(() => import("../chat/ScheduledList").then((m) => ({ default: m.ScheduledSection })));
const TravelSettings = lazy(() => import("../settings/TravelSection").then((m) => ({ default: m.TravelSection })));
const NotificationsSettings = lazy(() => import("../NotificationsSection").then((m) => ({ default: m.NotificationsSection })));
const AppearanceSettings = lazy(async () => {
  const [
    { AppearanceSection },
    { AccessibilitySection },
  ] = await Promise.all([
    import("../AppearanceSection"),
    import("../Speak"),
  ]);
  return { default: function AppearanceSettings() { return <><AppearanceSection /><AccessibilitySection /></>; } };
});
const KeyboardSettings = lazy(async () => {
  const [
    { KeyboardSection },
    { ConsoleModeSetting },
    { TextActionsSection },
  ] = await Promise.all([
    import("../settings/KeyboardSection"),
    import("./ConsoleMode"),
    import("../settings/TextActionsSection"),
  ]);
  return { default: function KeyboardSettings() { return <><KeyboardSection /><ConsoleModeSetting /><TextActionsSection /></>; } };
});
const ComputerSettings = lazy(async () => {
  const [
    { GpuSection },
    { AutoSetupCard },
    { ClusterStatusCard },
    { ChatsAtOnce },
    { GuardSection },
    { ProcessorCard },
    { FastModelCard },
    { LightProfileSection },
    { DataDriveSection },
    { HeavyFolderSection },
    { VideoEncoderSection },
    { NoctaliaSection },
    { ComputerHelpSection },
  ] = await Promise.all([
    import("../GpuSection"),
    import("../AutoSetupCard"),
    import("../ClusterStatusCard"),
    import("../ChatsAtOnce"),
    import("../GuardSection"),
    import("../ProcessorCard"),
    import("../settings/FastModelCard"),
    import("../LightProfileSection"),
    import("../DataDriveSection"),
    import("../HeavyFolderSection"),
    import("../settings/VideoEncoderSection"),
    import("../settings/NoctaliaSection"),
    import("../settings/ComputerHelp"),
  ]);
  return {
    default: function ComputerSettings() {
      return <>
        <GpuSection /><AutoSetupCard /><ClusterStatusCard /><ChatsAtOnce card /><GuardSection />
        <ProcessorCard /><FastModelCard /><LightProfileSection /><DataDriveSection /><HeavyFolderSection />
        <VideoEncoderSection /><NoctaliaSection /><ComputerHelpSection />
      </>;
    },
  };
});
const PrivacySettings = lazy(async () => {
  const [
    { PrivacySection },
    { OwnNetworkSection },
    { AutoReviewSection },
    { WebFilterSection },
    { ComputerSection },
    { VisionModelsSection },
  ] = await Promise.all([
    import("../settings/PrivacySection"),
    import("../settings/OwnNetwork"),
    import("../settings/PermissionsSection"),
    import("../settings/WebFilterSection"),
    import("../ComputerSection"),
    import("../settings/VisionModelsSection"),
  ]);
  return { default: function PrivacySettings() { return <><PrivacySection /><OwnNetworkSection /><AutoReviewSection /><WebFilterSection /><ComputerSection /><VisionModelsSection /></>; } };
});
const PhoneSettings = lazy(async () => {
  const [
    { PhoneSection },
    { HistoryCacheCard },
    { CloudHubSection },
    { TasksSyncSection },
    { DeviceKeysSection, AccessLogSection },
    { WatchPairingSection },
    { ComputersSection },
    { TelegramSection },
    { PhoneLogsSection },
  ] = await Promise.all([
    import("../settings/PhoneSection"),
    import("../settings/HistoryCacheCard"),
    import("../settings/CloudHubSection"),
    import("../settings/TasksSyncSection"),
    import("../AccessLogSection"),
    import("../WatchPairingSection"),
    import("../ComputersSection"),
    import("../TelegramSection"),
    import("../PhoneLogsSection"),
  ]);
  return {
    default: function PhoneSettings() {
      return <>
        <PhoneSection /><HistoryCacheCard /><CloudHubSection /><TasksSyncSection /><DeviceKeysSection />
        <WatchPairingSection /><ComputersSection /><TelegramSection /><PhoneLogsSection /><AccessLogSection />
      </>;
    },
  };
});
const WatchSettings = lazy(async () => {
  const [
    { WearInstallSection },
    { WatchNotifyTest },
  ] = await Promise.all([
    import("../settings/WearInstallSection"),
    import("../WatchNotifyTest"),
  ]);
  return { default: function WatchSettings() { return <><WearInstallSection /><div className="card"><WatchNotifyTest /></div></>; } };
});
const ConnectorSettings = lazy(async () => {
  const [
    { ConnectorTools },
    { QuickAskCard },
  ] = await Promise.all([
    import("../ConnectorTools"),
    import("../settings/QuickAskCard"),
  ]);
  return { default: function ConnectorSettings() { return <><div className="card"><ConnectorTools /></div><QuickAskCard /></>; } };
});
const AccountsSettings = lazy(async () => {
  const [
    { HuggingFaceTokenSection },
    { FreeCloudSection },
    { GoogleDriveSection },
    { OneDriveSection },
    { Sync },
    { ImportChats },
    { ImportPeopleChats },
    { ResetSection },
  ] = await Promise.all([
    import("../settings/HuggingFaceTokenSection"),
    import("../settings/FreeCloudSection"),
    import("../settings/GoogleDriveSection"),
    import("../settings/OneDriveSection"),
    import("../settings/Sync"),
    import("../ImportChats"),
    import("../ImportPeopleChats"),
    import("../ResetSection"),
  ]);
  return {
    default: function AccountsSettings() {
      return <>
        <HuggingFaceTokenSection /><FreeCloudSection /><GoogleDriveSection /><OneDriveSection />
        <Sync /><ImportChats /><ImportPeopleChats /><ResetSection />
      </>;
    },
  };
});
const BusinessSettings = lazy(async () => {
  const { CopilotSection, BusinessSection } = await import("../BusinessSection");
  return { default: function BusinessSettings() { return <><CopilotSection /><BusinessSection /></>; } };
});
const DevelopersSettings = lazy(async () => {
  const [
    { McpServerSection },
    { PhoneTargetsSection },
    { ControlSafetySection },
    { BrowserSitesSection, BrowserSection },
    { ChatChecksSection },
    { CheckpointsSection },
    { ApiKeysSection },
  ] = await Promise.all([
    import("../McpServerSection"),
    import("../PhoneTargetsSection"),
    import("../settings/ControlSafetySection"),
    import("../BrowserSection"),
    import("../ChatChecksSection"),
    import("../CheckpointsSection"),
    import("../ApiKeysSection"),
  ]);
  return {
    default: function DevelopersSettings() {
      return <>
        <McpServerSection /><PhoneTargetsSection /><ControlSafetySection /><BrowserSitesSection />
        <BrowserSection /><ChatChecksSection /><CheckpointsSection /><ApiKeysSection />
        {isRemote() && <section className="card"><p className="muted small">{getLocale() === "he" ? "מפתחות גישה לאפליקציות ומפתח התוסף לדפדפן מוצגים רק במחשב עצמו: הם סודות שפותחים את KesherAI." : "App access keys and the browser extension's key are shown only on the computer itself: they are secrets that open KesherAI."}</p></section>}
      </>;
    },
  };
});

/**
 * The settings in categories; only the open one is drawn (and asks the computer anything). Ordered from research
 * (Open WebUI 0.11, LM Studio, Msty, Jan; see docs/RESEARCH_LOG.md): everyday choices first, one category per
 * subject (notifications and privacy got their own instead of "General" holding everything), data and reset
 * last, and one search over every setting by its words.
 */
const SETTINGS_CATS: Array<{ id: string; icon: string; en: string; he: string; words: string; render: () => React.ReactNode }> = [
  { id: "general", icon: "⚙", en: "General", he: "כללי", words: "name about you gender address male female שם עלייך פנייה זכר נקבה models per job set up missing download suggested מודל לכל תפקיד הגדר חסר הורד מוצע model models default chat image voice speech microphone read aloud מודל מודלים ברירת מחדל צאט קול דיבור הקראה מיקרופון auto router strengths אוטומטי נתב חוזקות", render: () => <><AboutYou /><ModelJobsSection /><ActiveModels /><AutoModelSection /><SpeechSection /></> },
  { id: "chats", icon: "💬", en: "Chats", he: "צ'אטים", words: "model team translator translation language hebrew english צוות מודלים מתרגם תרגום שפה עברית אנגלית chat buttons bar toolbar show hide steps browser files coach context team group כפתורים צאט סרגל להציג להסתיר שלבים דפדפן קבצים מאמן הקשר צוות", render: () => <ChatsSettings /> },
  { id: "agents", icon: "🤖", en: "Agents", he: "סוכנים", words: "agents sub-agents helpers lead agent lookup research build model swap at once queue steps background antigravity סוכנים סוכן משנה סוכן ראשי חיפוש מחקר בנייה מודל החלפה בבת אחת תור צעדים ברקע", render: () => <AgentsSettings /> },
  { id: "approvals", icon: "✅", en: "Approvals", he: "אישורים", words: "approvals grants revoke always allow for this chat for 1 hour until I revoke helpers time left permissions אישורים הרשאות בטל לצ'אט הזה לשעה עד שאבטל עוזרים זמן שנשאר", render: () => <ApprovalsSettings /> },
  { id: "inbox", icon: "📥", en: "Task inbox", he: "תיבת משימות", words: "task inbox kesher-inbox antigravity gemini run daily limit quota branch push agy paths commands busy game editor gpu ai studio תיבת משימות אנטיגרביטי ג׳מיני הפעל מכסה סף יומי ענף דחיפה נתיבים פקודות עסוק משחק עורך כרטיס מסך", render: () => <InboxSettings /> },
  { id: "study", icon: "🎓", en: "Study", he: "לימודים", words: "study goal daily streak reminder path duolingo steps מסלול שלבים דולינגו lectures recordings audio delete semester keep student יעד יומי רצף תזכורת לימודים הרצאות הקלטות אודיו מחיקה סמסטר לשמור סטודנט", render: () => <StudySettings /> },
  { id: "scheduled", icon: "📅", en: "Scheduled", he: "משימות מתוזמנות", words: "scheduled tasks recurring every morning daily weekly cron repeat pause run now משימות מתוזמנות חוזר כל בוקר יומי שבועי השהיה הרץ עכשיו", render: () => <ScheduledSettings /> },
  { id: "travel", icon: "✈", en: "Travel", he: "טיסות ומלונות", words: "travel flights hotels trip price watch alert amadeus duffel shekel exchange rate bank of israel el al israir arkia טיסות מלונות טיול מעקב מחיר התראה שער שקל בנק ישראל אל על ישראייר ארקיע", render: () => <TravelSettings /> },
  { id: "notifications", icon: "🔔", en: "Notifications", he: "התראות", words: "notifications phone push ntfy approve deny waiting done התראות פוש אישור דחייה מחכה הסתיים טלפון", render: () => <NotificationsSettings /> },
  { id: "appearance", icon: "🎨", en: "Appearance and accessibility", he: "מראה ונגישות", words: "theme dark light colors font size language rtl accessibility contrast motion ערכת נושא כהה בהיר צבעים גופן גודל שפה נגישות ניגודיות תנועה", render: () => <AppearanceSettings /> },
  { id: "keyboard", icon: "⌨", en: "Keyboard and helpers", he: "מקלדת ועוזרים", words: "console mode controller handheld ally big picture קונסולה שלט keyboard shortcuts keys hotkey ctrl alt change remap dictation text helper actions buttons game palette מקלדת קיצורים מקשים צירוף שינוי הכתבה עוזר טקסט פעולות כפתורים משחקים", render: () => <KeyboardSettings /> },
  { id: "computer", icon: "🖥", en: "Computer and graphics card", he: "המחשב וכרטיס המסך", words: "set up by itself auto install starter model download consent התקנה אוטומטית מודל פתיחה הורדה הסכמה my computers cluster split second computer cable wifi המחשבים שלי פיצול מחשב שני כבל fast cpu model gate quick answer translate מודל מהיר שער תשובה מהירה תרגום install processor temperature reader cpu temp libre hardware monitor קורא טמפרטורת מעבד התקנה חום light profile heavy app game fullscreen פרופיל קל משחק מסך מלא heavy folder bulky data drive storage temp checkpoints כונן נתונים אחסון drive disk space engines move E: כבדים כונן מקום דיסק מנועים העברה video encoder nvenc amf qsv quick sync videotoolbox vaapi x264 export proxy קידוד וידאו מקודד ייצוא noctalia waybar bar linux desktop נוקטליה בר לינוקס parallel chats at once slots context במקביל צאטים שיחות הקשר gpu graphics card vram temperature unload idle minutes ram cpu limit guard performance כרטיס מסך טמפרטורה פריקה לפרוק דקות זיכרון מעבד הגבלה ביצועים עומס kesherd rust service שירות", render: () => <ComputerSettings /> },
  { id: "privacy", icon: "🛡", en: "Privacy and permissions", he: "פרטיות והרשאות", words: "leak guard never send train training sensitive keys passwords hide redact הגנה מדליפה לעולם לא לשלוח אימון מאמן מידע רגיש מפתחות סיסמאות הסתרה permissions auto review reviewer smart approvals אישורים אוטומטיים בודק always allow approve rules computer control screen mouse access log privacy web search safe search censorship blocked sites onion dark web tor חיפוש סינון צנזורה אתרים חסומים דארק ווב הרשאות תמיד לאשר כללים שליטה במחשב מסך עכבר יומן גישה פרטיות vision models test qwen ui-tars מודל ראייה בדיקת מודלי ראייה tailscale tailnet ts.net my network own network רשת טיילסקייל הרשת שלי", render: () => <PrivacySettings /> },
  { id: "phone", icon: "📱", en: "Phone and remote access", he: "טלפון וגישה מרחוק", words: "phone remote anywhere tunnel qr pair device keys tailscale telegram computers start with computer access log טלפון מרחוק מכל מקום מנהרה קוד סריקה מכשירים מפתחות טלגרם מחשבים הפעלה עם המחשב יומן גישה kesher cloud hub relay tasks ענן קשר מרכז משימות google drive sync all devices סנכרון כל המכשירים watch wear revoke phone log יומן הטלפון שעון בטל שעון history offline copy היסטוריה עותק לא מקוון", render: () => <PhoneSettings /> },
  { id: "watch", icon: "⌚", en: "Watch", he: "שעון", words: "watch wear os smartwatch install watch app galaxy watch pixel watch wireless debugging pairing code adb update שעון שעון חכם התקנה אפליקציית שעון צימוד קוד ניפוי באגים אלחוטי עדכון", render: () => <WatchSettings /> },
  { id: "connector", icon: "🔌", en: "Connector", he: "מחבר לאפליקציות אחרות", words: "quick answers תשובות מהירות connector mcp claude gemini tools areas design 3d sound pictures video engines study game dev preset approve allow other apps מחבר כלים תחומים עיצוב תלת ממד שמע תמונות וידאו מנועים לימוד משחק אישור אפליקציות אחרות", render: () => <ConnectorSettings /> },
  { id: "accounts", icon: "☁", en: "Accounts, backup and data", he: "חשבונות, גיבוי ונתונים", words: "free cloud groq openrouter cloudflare mistral zhipu glm gemini keys ענן חינמי מפתחות hugging face token hf gated models download טוקן הגנה מודלים מוגנים הורדה google drive onedrive sync backup import chats chatgpt claude whatsapp instagram ווטסאפ וואטסאפ אינסטגרם reset delete data גוגל דרייב סנכרון גיבוי ייבוא שיחות איפוס מחיקה נתונים", render: () => <AccountsSettings /> },
  { id: "business", icon: "🏢", en: "Organisation", he: "ארגון", words: "business organisation copilot team policy ארגון עסקי צוות מדיניות", render: () => <BusinessSettings /> },
  { id: "developers", icon: "🔧", en: "For developers", he: "למפתחים", words: "developer chat checks evals בדיקות צאט mcp server api keys safety sensitive reviewer javascript בטיחות רגיש בודק browser sites אתרים extension phone targets מפתחים שרת מפתחות api תוסף דפדפן", render: () => <DevelopersSettings /> },
];
/** Old links keep working after the reorganisation. */
const MOVED: Record<string, string> = { accessibility: "appearance" };

/** True on a light theme (the colour of a category depends on it). */
const isLight = () => document.documentElement.dataset.light === "1";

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
  return (
    <div className="page settings-page">
      <div className="row"><h1 className="grow">{t("settings")}</h1><button type="button" onClick={openWelcome}>{he ? "הצג את מסך הפתיחה שוב" : "Show the welcome again"}</button></div>
      <div className="settings-search">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={he ? "חיפוש בהגדרות (למשל: פריקה, התראות, טלפון)" : "Search settings (e.g. unload, notifications, phone)"} aria-label={he ? "חיפוש בהגדרות" : "Search settings"} />
        {terms.length > 0 && (
          <div className="settings-found" role="list">
            {found.length === 0 && <p className="muted small">{he ? "לא נמצאה הגדרה כזו. נסו מילה אחרת." : "No setting matches. Try another word."}</p>}
            {found.map((c) => (
              <a key={c.id} role="listitem" className="cat-coded" style={categoryStyle(c.id, isLight())} href={`#/settings/${c.id}`} onClick={() => setQ("")}>
                <span aria-hidden="true"><Glyph of={c.icon} /></span> {he ? c.he : c.en}
              </a>
            ))}
          </div>
        )}
      </div>
      <div className="settings-layout">
        <nav className="settings-cats" aria-label={t("settings")}>
          {SETTINGS_CATS.map((c) => (
            <a key={c.id} className="cat-coded" style={categoryStyle(c.id, isLight())} href={`#/settings/${c.id}`} aria-current={c.id === current.id ? "page" : undefined}>
              <span aria-hidden="true"><Glyph of={c.icon} /></span> {he ? c.he : c.en}
            </a>
          ))}
        </nav>
        <div className="settings-body">
          <Suspense key={current.id} fallback={<div className="page-loading" aria-busy="true" />}>
            {current.render()}
          </Suspense>
        </div>
      </div>
    </div>
  );
}



