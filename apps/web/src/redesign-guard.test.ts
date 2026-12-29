/**
 * What the desktop redesign could drop without any error (docs/design/desktop-redesign-screens.md). Source checks:
 * the class hooks the controller looks elements up by, the message box's keys, and what each Settings category holds
 * (the category ids themselves are checked in page-surface.test.ts).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// flake-scan-ok: a relative specifier, resolved from this file (not an absolute path)
const src = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the class hooks gamepad.ts looks up are still in the markup", () => {
  const hooks: Array<[file: string, markup: RegExp]> = [
    ["./Composer.tsx", /className=\{`composer/], // ".composer"
    ["./pages/Conversation.tsx", /className="send stop"/], // "main .send.stop"
    ["./ComposerBar.tsx", /className="box-bar"/], // "main .box-bar .chip.mic"
    ["./Mic.tsx", /className=\{`chip mic /],
    ["./Sidebar.tsx", /className=\{`sidebar\$/], // ".sidebar a[href^='#/']"
  ];
  for (const [file, markup] of hooks) assert.match(src(file), markup, `${file} lost a class gamepad.ts needs`);
});

test("Enter sends from both message boxes, Alt+Enter steers, Enter and Escape work in the task search", () => {
  assert.match(src("./Composer.tsx"), /e\.key === "Enter" && !e\.shiftKey[\s\S]{0,80}onSend\(e\.altKey\)/);
  assert.match(src("./pages/Conversation.tsx"), /onSend=\{\(alt\) => void send\(alt\)\}/);
  assert.match(src("./Home.tsx"), /onSend=\{\(\) => void start\(\)\}/);
  const inbox = src("./pages/TaskInboxPage.tsx");
  assert.match(inbox, /e\.key === "Enter" && shown\[0\]/);
  assert.match(inbox, /e\.key === "Escape"\) setQ\(""\)/);
});

test("every Settings section is still in its category", () => {
  const sections: Record<string, string> = {
    general: "AboutYou ModelJobsSection ActiveModels AutoModelSection SpeechSection",
    chats: "ModelTeamSection ChatBarSection",
    agents: "HelpersSection ClaudeWorkSection",
    approvals: "PermissionsSection",
    inbox: "TaskInboxSection StepPermissionsSettings",
    study: "StudySection",
    scheduled: "ScheduledSection",
    travel: "TravelSection",
    notifications: "NotificationsSection",
    appearance: "AppearanceSection AccessibilitySection",
    keyboard: "KeyboardSection ConsoleModeSetting TextActionsSection",
    computer: "GpuSection AutoSetupCard RustSwitchCard ClusterStatusCard ChatsAtOnce GuardSection ProcessorCard FastModelCard LightProfileSection DataDriveSection HeavyFolderSection VideoEncoderSection NoctaliaSection ComputerHelpSection",
    privacy: "PrivacySection OwnNetworkSection AutoReviewSection WebFilterSection ComputerSection VisionModelsSection",
    phone: "PhoneSection HistoryCacheCard CloudHubSection TasksSyncSection DeviceKeysSection WatchPairingSection ComputersSection TelegramSection PhoneLogsSection AccessLogSection",
    watch: "WearInstallSection WatchNotifyTest",
    connector: "ConnectorTools QuickAskCard",
    accounts: "HuggingFaceTokenSection FreeCloudSection GoogleDriveSection OneDriveSection Sync ImportChats ImportPeopleChats ResetSection",
    business: "CopilotSection BusinessSection",
    developers: "McpServerSection PhoneTargetsSection ControlSafetySection BrowserSitesSection BrowserSection ChatChecksSection CheckpointsSection ApiKeysSection",
  };
  const page = src("./pages/Settings.tsx");
  for (const [id, names] of Object.entries(sections)) {
    const entry = page.split("\n").find((line) => line.includes(`{ id: "${id}", icon:`)) ?? "";
    for (const name of names.split(" ")) assert.match(entry, new RegExp(`<${name}\\b`), `Settings > ${id} lost ${name}`);
  }
});

test("Models: the screen's order is the page's order, so the keyboard follows it", () => {
  const css = readFileSync(new URL("./pages/models-wide.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /\.models-page > [^{]*\{[^}]*\border:/);
  const page = readFileSync(new URL("./pages/Models.tsx", import.meta.url), "utf8");
  assert.ok(page.indexOf("{wide && installed}") < page.indexOf("<StartHere onChange"));
  assert.ok(page.indexOf("<StartHere onChange") < page.indexOf("{!wide && installed}"));
});
