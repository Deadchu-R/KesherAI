import { usePersonas } from "../Personas";
import { ModelsBackLine } from "../chat/ModelsBackLine";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { appearanceChanged } from "../appearance";
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChatBarButton, barShows, useBarDefaults } from "../ChatBar";
import type { AgentEvent, AgentSessionInfo, ConversationSummary, JobProgress, ModelInfo, PermissionMode, QueueMode, Teammate, ThinkingLevel, WebPrefs } from "@kesher/shared";
import { SPECIALISTS, stopAsks, wantsSteer, type StopAfter } from "@kesher/shared";
import { api, withToken } from "../api";
import { desktop, refreshLibrary, toast, useActivity, useLibrary } from "../library";
import { chatStatus, contextShare, imageForkAt, kTokens } from "../chat-status";
import { useModels } from "../useModels";
import { RichText } from "../RichText";
import { PromptTextarea, expandSlash, type SlashCommand } from "../SlashMenu";
import { QueueChips, queueMode } from "../chat/QueueChips";
import { messageVersions, openVersion, takeVersionScroll } from "../branch-versions";
import { ContextRing } from "../chat/ContextRing";
import { CacheChip } from "../chat/CacheChip";
import { dayBreaks, dayLabel } from "../chat-archive";
import { deleteChatForever, setArchived } from "./ArchivedPage";
import { TurnDoneLine, TurnStatusLine } from "../chat/TurnStatusLine";
import { openRerouteOffer } from "../chat/reroute-line";
import { currentGuardAdvice } from "../chat/run-guard-line";
import { ackShows, bigAsked, foldAcks, foldPlans, gateHidden, gateInputs } from "../chat/gate-view";
import { todoCount, todoView } from "../chat/todo-view";
import { turnStatus, turnSummary } from "../turn-status";
import { ChatLiveContext, mergeProgress } from "../chat/ChatLive";
import { shortModelName } from "../ModelMenu";
import { TrainWarnLine, guardBeforeSend } from "../privacy";
import { useWebSearch } from "../WebToggle";
import { UnityChip } from "../UnityChip";
import { ComfyChip } from "../ComfyChip";
import { useParts } from "../parts";
import { takeOpening } from "../phone";
import { SpeakButton, autoSpeak, speak } from "../Speak";
import { usePluginUi } from "../plugins";
import { SHOW_BROWSER_EVENT } from "../open-in-browser";
import { clampPaneWidth, expandedPaneWidth, initialPaneWidth } from "../paneWidth";
import { WebPrefsChip } from "../WebPrefsChip";
import { answerSources } from "../answerSources";
import { answerTokens, cachePercent, pinnedCalls } from "../answer-tokens";
import { ActivityGroup, groupSummary, type Step } from "../Activity";
import { getLocale, t, he$ } from "../i18n";
import { takeFrameLine } from "../scene-frame";
import { blueprintContext, chatBlueprint } from "../blueprint-chat";
import { useChatAttach } from "../ChatAttach";
import { ComposerBar } from "../ComposerBar";
import { itemFromResult, openedFile, resultExtra } from "../surfaces";
import { pickCloudModel } from "../remote-surface";
import { SurfaceCard, SurfaceOpenCard, useSurfaces } from "../chat/surface-ui";
import { plansOf } from "../plan-view";
import { useOwnerTyping } from "../chat/ShareReplies";
import { ScheduledButton } from "../chat/ScheduledList";
import { CanvasButton, GroupButton, TeamButton, TimersButton, BackgroundCommandsRow, exportChat, openChatCanvas } from "../chat/ChatHeaderTools";
import { DeviceBadge } from "../chat/DeviceBadge";
import { AttachmentChips } from "../chat/Attachments";
import { gateNoteText } from "../chat/gate-text";
import { namedDocuments, splitAttachments } from "../attach-lines";
import { isShortcut } from "../keyboard";
import { LineIcon } from "../ui/Glyph";
import { StatusCard } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import { LeadLive } from "./LeadLive";
import { ChipRow } from "../ui/ChipRow";
import { ConnectorSignIn } from "./conversation/ConnectorSignIn";
import { helperIsLive, useHelperRuns, useTaskSteps } from "./conversation/conversationData";
import { lazyChat } from "./conversation/lazyChat";
import { ControlApproval, PluginFrame } from "./conversation/lazyParts";
import "./conversation.page.css";
// The control card's style stays with the chat page: its surfaces draw it at once.
import "../control-card.css";
import "./conversation/lazyChat.css";

const queueMention = (text: string, skip: readonly string[]) => import("../mention-task").then((m) => m.queueMention(text, skip));
const MentionFollow = lazy(() => import("../MentionFollow").then((m) => ({ default: m.MentionFollow })));
// Keep the editor and terminal out of the first paint and reserve the IDE column while it loads.
const Workspace = lazy(() => import("../ide/Workspace").then((m) => ({ default: m.Workspace })));

// The text transcript and composer stay in this chunk. Cards and panels load when their own conditions are met.
const RunReceipt = lazyChat(async () => ({ default: (await import("../RunReceipt")).RunReceipt }));
const ReportDialog = lazyChat(async () => ({ default: (await import("../ReportDialog")).ReportDialog }));
const SideChat = lazyChat(async () => ({ default: (await import("../chat/SideChat")).SideChat }));
const TodoCard = lazyChat(async () => ({ default: (await import("../chat/TodoCard")).TodoCard }));
const RunGuardLine = lazyChat(async () => ({ default: (await import("../chat/RunGuardLine")).RunGuardLine }));
const RerouteLine = lazyChat(async () => ({ default: (await import("../chat/RerouteLine")).RerouteLine }));
const GateAckLine = lazyChat(async () => ({ default: (await import("../chat/GateCards")).GateAckLine }));
const GateInputToggle = lazyChat(async () => ({ default: (await import("../chat/GateCards")).GateInputToggle }));
const GatePlanCard = lazyChat(async () => ({ default: (await import("../chat/GateCards")).GatePlanCard }));
const QuickAnswerBar = lazyChat(async () => ({ default: (await import("../chat/GateCards")).QuickAnswerBar }));
const TranslatedText = lazyChat(async () => ({ default: (await import("../chat/GateCards")).TranslatedText }), ({ text, render }) => render(text));
const CoachPanel = lazyChat(async () => ({ default: (await import("../CoachPanel")).CoachPanel }));
const FilesPanel = lazyChat(async () => ({ default: (await import("../FilesPanel")).FilesPanel }));
const SourcesPanel = lazyChat(async () => ({ default: (await import("../SourcesPanel")).SourcesPanel }));
const StepsPanel = lazyChat(async () => ({ default: (await import("../StepsPanel")).StepsPanel }));
const SessionEnvBar = lazyChat(async () => ({ default: (await import("../CodeEnvironment")).SessionEnvBar }));
const ApprovalCard = lazyChat(async () => ({ default: (await import("../ChatCards")).ApprovalCard }));
const QuestionCard = lazyChat(async () => ({ default: (await import("../ChatCards")).QuestionCard }));
const ToolCard = lazyChat(async () => ({ default: (await import("../ChatCards")).ToolCard }));
const PlanCard = lazyChat(async () => ({ default: (await import("../PlanCard")).PlanCard }));
const PlanSheet = lazyChat(async () => ({ default: (await import("../PlanCard")).PlanSheet }));
const HelperCard = lazyChat(async () => ({ default: (await import("../Helpers")).HelperCard }));
const HelperSheet = lazyChat(async () => ({ default: (await import("../Helpers")).HelperSheet }));
const HelperSwapNotice = lazyChat(async () => ({ default: (await import("../Helpers")).HelperSwapNotice }));
const HelpersStrip = lazyChat(async () => ({ default: (await import("../Helpers")).HelpersStrip }));
const ShareDialog = lazyChat(async () => ({ default: (await import("../chat/ShareDialog")).ShareDialog }));
const BlueprintChatPanel = lazyChat(async () => ({ default: (await import("../BlueprintChatPanel")).BlueprintChatPanel }));
const BrowserPanel = lazyChat(async () => ({ default: (await import("../BrowserPanel")).BrowserPanel }));
const VoiceMode = lazyChat(async () => ({ default: (await import("../VoiceMode")).VoiceMode }));
const ContextPanel = lazyChat(async () => ({ default: (await import("../ContextPanel")).ContextPanel }));
const PermissionsSection = lazyChat<{ conversationId: string; modelId: string }>(async () => ({ default: (await import("../settings/PermissionsSection")).PermissionsSection }));

/**
 * Parts many chat surfaces share. Named here so they load with the chat page, not with each surface's first open
 * (they were in the first paint until it was slimmed; surfaces-budget.test.ts).
 */
export const CHAT_SURFACE_PARTS = [StatusCard, loadState, LeadLive, ChipRow, SPECIALISTS];

/** The first line of a guest's message in a shared chat (core shared-chat.ts guestMessage). */
const GUEST_LABEL = /^\[Guest: ([^\]\n]{1,40})\]\n/;
const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** "Auto"'s reasons (strength ids, packages/core/src/model-router.ts), in the user's language. */
const ROUTE_WHY: Record<string, [string, string]> = {
  tools: ["כלים", "tools"],
  hebrew: ["כתיבה בעברית", "Hebrew writing"],
  code: ["קוד", "code"],
  research: ["מחקר ברשת", "web research"],
  vision: ["תמונה", "a picture"],
  fast: ["תשובה קצרה", "a short answer"],
  general: ["רגיל", "general"],
};
/** @returns The reason on "Auto"'s line for a strength id. */
const routeWhy = (why: string) => { const w = ROUTE_WHY[why] ?? ROUTE_WHY.general!; return L(w[0], w[1]); };
/** @returns A model's name for "Auto"'s line, without the file's quantization ("Qwen3.6-27B-Q4_K_M" → "Qwen3.6-27B"). */
const routeName = (id: string) => shortModelName(id).replace(/[-_.](?:UD[-_])?(?:I?Q\d\w*|F16|BF16|F32)$/i, "");
/** The apps a chat can be imported from, by name (Settings › Accounts, backup and data › Import chats). */
const IMPORT_NAMES: Record<string, string> = { chatgpt: "ChatGPT", claude: "Claude", gemini: "Gemini", openwebui: "Open WebUI", lmstudio: "LM Studio", jan: "Jan", "claude-code": "Claude Code" };

type Loaded = ConversationSummary & { session: AgentSessionInfo; events: AgentEvent[]; interruptedAt?: string; interruptedWhy?: "stuck" };
type Ev<T extends AgentEvent["type"]> = Extract<AgentEvent, { type: T }>;

/**
 * One conversation: chat or code, with live events, approvals and questions.
 *
 * @param p.id - The chat.
 * @param p.helper - A helper run to open once it is known (from a helper's notification): its card is scrolled to on
 *   a computer, its bottom sheet opens on a phone.
 */
export function ConversationPage({ id, helper }: { id: string; helper?: string }) {
  const [conv, setConv] = useState<Loaded | null>(null);
  const [editingSeq, setEditingSeq] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const [events, setEvents] = useState<AgentEvent[]>([]);
  // Sub-agents: their runs come with the chat's events (`helpers`), so the phone in remote sees the same.
  const helpers = useHelperRuns(id);
  // The chat surfaces of what is installed (surfaces.ts): which tool step made which item, and its card.
  const surfaces = useSurfaces();
  // The chat's plans (2+ sub-agents for one job, or a deep research): one Plan card each (PlanCard.tsx).
  const plans = useMemo(() => plansOf(helpers.runs), [helpers.runs]);
  const setHelperRuns = helpers.set;
  const [helperSheet, setHelperSheet] = useState<string | null>(null);
  // Opened from a helper's notification: show that helper once its run arrives (the card if the thread has it).
  const helperOpened = useRef(false);
  useEffect(() => {
    if (!helper || helperOpened.current || !helpers.runs.some((r) => r.id === helper)) return;
    helperOpened.current = true;
    const card = document.getElementById(`helper-${helper}`);
    if (card && !matchMedia("(max-width: 760px)").matches) card.scrollIntoView({ block: "center", behavior: "smooth" });
    else setHelperSheet(helper);
  }, [helper, helpers.runs]);
  // A long chat opens with its latest part drawn; earlier parts on request (a long chat stays quick).
  const [shownBlocks, setShownBlocks] = useState(150);
  useEffect(() => {
    setShownBlocks(150);
  }, [id]);
  const [info, setInfo] = useState<AgentSessionInfo | null>(null);
  const [streaming, setStreaming] = useState<Record<number, string>>({});
  // The gate's live translation of each turn being written (`translated_delta`; not saved, the final answer has it).
  const [translated, setTranslated] = useState<Record<number, string>>({});
  /** Live output of running tools (builds, commands), by call id. */
  const [liveOut, setLiveOut] = useState<Record<string, string>>({});
  // Running media jobs' progress (tool_progress: steps and preview frames), only while the page is open.
  const [jobProgress, setJobProgress] = useState<Record<string, JobProgress>>({});
  const [input, setInput] = useState("");
  // What a message typed while the chat works does: waits (queue) or joins the running turn (steer).
  const [qMode, setQMode] = useState<QueueMode>(queueMode);
  // Stop was pressed with messages waiting: the queue asks "Stop and send next" or "Stop and clear queue".
  const [stopAsk, setStopAsk] = useState(false);
  // A tool's own view (MCP Apps) can put text in the message box; the person sends it.
  useEffect(() => {
    const on = (e: Event) => {
      const text = String((e as CustomEvent).detail ?? "");
      if (text) setInput((v) => (v.trim() ? `${v}\n${text}` : text));
    };
    addEventListener("kesher:compose", on);
    return () => removeEventListener("kesher:compose", on);
  }, []);
  const personas = usePersonas();
  const [error, setError] = useState("");
  const [editingTitle, setEditingTitle] = useState(false);
  // The chat's approvals (what runs without asking, and for how long).
  const [approvalsOpen, setApprovalsOpen] = useState(false);
  const barDefaults = useBarDefaults();
  // "Report a problem" for this chat's faults.
  const [reportOpen, setReportOpen] = useState(false);
  const [titleMenu, setTitleMenu] = useState(false);
  const [openedAt] = useState(() => Date.now());
  const [coachOpen, setCoachOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [web, setWeb] = useWebSearch();
  const [voice, setVoice] = useState(false);
  // Voice (Settings → Parts): the microphone, voice mode and reading aloud.
  const voicePart = useParts().on("voice");
  const [askPhoto, setAskPhoto] = useState(false);
  // Opened from the phone (shared from another app, or a widget button): a draft, voice mode, or the camera.
  useEffect(() => {
    const apply = () => {
      const o = takeOpening(id);
      if (o?.draft) setInput((v) => (v ? `${v}\n${o.draft}` : o.draft!));
      if (o?.voice) setVoice(true);
      if (o?.photo) setAskPhoto(true);
    };
    apply();
    const on = (e: Event) => (e as CustomEvent<string>).detail === id && apply();
    addEventListener("kesher-opening", on);
    return () => removeEventListener("kesher-opening", on);
  }, [id]);
  const voiceOn = useRef(false);
  voiceOn.current = voice;
  const [openPanel, setOpenPanel] = useState("");
  const pluginUi = usePluginUi();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setSlot(document.getElementById("appbar-title"));
  }, []);
  const [filesOpen, setFilesOpen] = useState(false);
  const [ideOpen, setIdeOpen] = useState<boolean | null>(null);
  // An Unreal Blueprint connected to this chat (the 🔷 Blueprint panel).
  const [bpPath, setBpPath] = useState(() => chatBlueprint(id));
  const [bpOpen, setBpOpen] = useState(false);
  const [hasUnreal, setHasUnreal] = useState(false);
  useEffect(() => {
    void api<{ connected: boolean; projects: string[] }>("/api/unreal").then((r) => setHasUnreal(r.connected || r.projects.length > 0), () => setHasUnreal(false));
  }, []);
  const [dragging, setDragging] = useState(false);
  const [fileCount, setFileCount] = useState(0);
  const { models } = useModels("chat");
  const { conversations } = useLibrary();
  const branches = conversations.filter((c) => c.branchOf?.id === id);
  const bottom = useRef<HTMLDivElement>(null);

  // A live stream that went quiet (a phone's network, the tunnel) is opened again with the chat as it is now:
  // found on the phone, the page kept "Working…" and the stop button after the run had stopped.
  const [resync, setResync] = useState(0);
  // When she pressed Stop, so the screen-reader line says "Stopped" and not "The answer is ready" (NVDA pass, t50).
  const [stopAsked, setStopAsked] = useState(0);
  // "Try again": a run that has said nothing for two minutes (no text, no tool output) is shown as stuck.
  const lastWork = useRef(Date.now());
  const [stalled, setStalled] = useState(false);
  const runStatus = info?.status;
  useEffect(() => {
    lastWork.current = Date.now();
    setStalled(false);
    if (runStatus !== "running") return;
    const tm = setInterval(() => setStalled(Date.now() - lastWork.current > 120_000), 5000);
    return () => clearInterval(tm);
  }, [runStatus, id]);
  const retry = () => {
    setStalled(false);
    setError("");
    lastWork.current = Date.now();
    void api(`/api/conversations/${id}/retry`, { method: "POST" })
      .then(() => setTimeout(() => setResync((n) => n + 1), 1500))
      .catch((err: Error) => setError(err.message));
  };
  const shownId = useRef("");
  useEffect(() => {
    let es: EventSource | undefined;
    let cancelled = false;
    let heard = Date.now();
    const watchdog = setInterval(() => {
      if (!cancelled && !document.hidden && Date.now() - heard > 25_000) setResync((n) => n + 1);
    }, 5000);
    if (shownId.current !== id) {
      shownId.current = id;
      setConv(null);
      setEvents([]);
    }
    setStreaming({});
    setTranslated({});
    setLiveOut({});
    setJobProgress({});
    setError("");
    api<Loaded>(`/api/conversations/${id}`)
      .then((c) => {
        if (cancelled) return;
        setConv(c);
        setEvents(c.events);
        setInfo(c.session);
        const last = c.events.at(-1)?.seq ?? 0;
        es = new EventSource(withToken(`/api/conversations/${id}/events?after=${last}`));
        es.onmessage = (m) => {
          heard = Date.now();
          const e = JSON.parse(m.data as string) as AgentEvent | ({ type: "info" } & AgentSessionInfo) | { type: "ping" };
          if (e.type === "ping") return;
          lastWork.current = Date.now();
          if (e.type === "info") {
            const { type: _t, ...rest } = e;
            setInfo(rest);
            if (rest.status === "idle") void refreshLibrary().catch(() => undefined);
            return;
          }
          if (e.type === "helpers") {
            setHelperRuns(e.runs);
            return;
          }
          if (e.type === "tool_progress") {
            setJobProgress((o) => ({ ...o, [e.callId]: mergeProgress(o[e.callId], e.progress) }));
            return;
          }
          if (e.type === "tool_output") {
            // Live output of a running build or command: kept only while the page is open (the result has the rest).
            setLiveOut((o) => ({ ...o, [e.callId]: ((o[e.callId] ?? "") + e.text).slice(-8000) }));
            return;
          }
          if (e.type === "assistant_delta") {
            setStreaming((s) => ({ ...s, [e.turn]: (s[e.turn] ?? "") + e.text }));
            return;
          }
          if (e.type === "translated_delta") {
            setTranslated((s) => ({ ...s, [e.turn]: (s[e.turn] ?? "") + e.text }));
            return;
          }
          if (e.type === "assistant") {
            setStreaming((s) => { const n = { ...s }; delete n[e.turn]; return n; });
            setTranslated((s) => { const n = { ...s }; delete n[e.turn]; return n; });
          }
          // "Read answers aloud": only answers that arrive now, not old ones replayed on opening.
          if (e.type === "assistant" && autoSpeak() && !voiceOn.current && Date.parse(e.at) > openedAt) void speak(e.text);
          if (e.type === "tool_call" && e.name.startsWith("browser_") && Date.parse(e.at) > openedAt) setBrowserOpen(true);
          if (e.type === "status" && e.status === "error") setError(e.message ?? "Error");
          setEvents((prev) => (prev.some((p) => p.seq === e.seq) ? prev : [...prev, e]));
        };
      })
      .catch((e: Error) => setError(e.message));
    return () => {
      cancelled = true;
      clearInterval(watchdog);
      es?.close();
    };
  }, [id, resync]);
  // The activity list (polled every few seconds) says the run ended but this page still shows it working: catch up.
  const activity = useActivity();
  const shownBusy = info?.status === "running" || info?.status === "waiting";
  const serverBusy = !!activity[id];
  useEffect(() => {
    if (!shownBusy || serverBusy) return;
    const tm = setTimeout(() => setResync((n) => n + 1), 4000);
    return () => clearTimeout(tm);
  }, [shownBusy, serverBusy]);

  // Follow new messages and steps while the user is at the bottom (reading further up stays put). The composer is
  // sticky over the end of the list, so the marker keeps a margin of its height (else it counts as already visible).
  const following = useRef(true);
  // Far from the end (read up): a ↓ button brings her back, as in ChatGPT and Claude.
  const [farUp, setFarUp] = useState(false);
  // When the page itself last scrolled to the end (its scroll events are not the user's).
  const autoAtRef = useRef(0);
  useEffect(() => {
    const el = bottom.current;
    if (!el) return;
    let scroller: HTMLElement | null = el.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    const target: HTMLElement | Window = scroller ?? window;
    const s = () => scroller ?? document.documentElement;
    const gap = () => s().scrollHeight - s().scrollTop - s().clientHeight;
    // Reading up while an answer is written (found on Linux, then on the phone: each new word pulled the view back
    // down). Any move up (wheel, finger, keys, scrollbar) stops following at once; coming back near the end resumes
    // it. The page's own scroll to the end only ever moves down, so a move up is always the user's.
    let lastTop = s().scrollTop;
    const onScroll = () => {
      const top = s().scrollTop;
      if (top < lastTop - 2 && Date.now() - autoAtRef.current > 150) following.current = false;
      else if (gap() < 80) following.current = true;
      setFarUp(gap() > 400);
      lastTop = top;
    };
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) following.current = false;
    };
    let touchY = 0;
    const onTouchStart = (e: TouchEvent) => {
      touchY = e.touches[0]?.clientY ?? 0;
    };
    const onTouchMove = (e: TouchEvent) => {
      // The finger moving down scrolls the page up.
      if ((e.touches[0]?.clientY ?? 0) > touchY + 4) following.current = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (/^(ArrowUp|PageUp|Home)$/.test(e.key)) following.current = false;
    };
    target.addEventListener("scroll", onScroll, { passive: true });
    target.addEventListener("wheel", onWheel as EventListener, { passive: true });
    target.addEventListener("touchstart", onTouchStart as EventListener, { passive: true });
    target.addEventListener("touchmove", onTouchMove as EventListener, { passive: true });
    addEventListener("keydown", onKey);
    return () => {
      target.removeEventListener("scroll", onScroll);
      target.removeEventListener("wheel", onWheel as EventListener);
      target.removeEventListener("touchstart", onTouchStart as EventListener);
      target.removeEventListener("touchmove", onTouchMove as EventListener);
      removeEventListener("keydown", onKey);
    };
    // Again once the chat has loaded: before that the end marker is not on the page, and nothing was listening
    // (so the view kept following however the user scrolled).
  }, [id, !!conv]);
  useEffect(() => {
    // Switched to another version of a message (‹ n/m ›): the same message stays in view, not the end of the chat.
    const seq = events.length ? takeVersionScroll(id) : undefined;
    if (seq !== undefined) {
      following.current = false;
      requestAnimationFrame(() => document.querySelector(`.msg.user[data-seq="${seq}"]`)?.scrollIntoView({ block: "center" }));
      return;
    }
    if (!following.current) return;
    autoAtRef.current = Date.now();
    bottom.current?.scrollIntoView({ block: "end" });
  }, [events.length, streaming]);

  // How long each answer took and how fast it was written (tokens per second, from the model's own counts): shown
  // small under the answer, as LM Studio and Open WebUI do.
  /** Runs whose receipt was undone ("Undo all"). */
  // The files put back, per run (all of them: the whole receipt shows undone).
  const undoneFiles = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const e of events) if (e.type === "undo_run") for (const f of e.files ?? []) (m.get(e.run) ?? m.set(e.run, new Set()).get(e.run)!).add(f);
    return m;
  }, [events]);
  const answerStats = useMemo(() => {
    const out = new Map<number, { seconds: number; tps?: number; tokens: number; wait?: number }>();
    let from = 0;
    let tokens = 0;
    // Writing speed from the time spent writing (after the first word), when the model's calls were timed; the
    // wait for the first word is shown apart.
    let timedTokens = 0;
    let writeMs = 0;
    let waitMs = 0;
    for (const e of events) {
      if (e.type === "user") {
        from = Date.parse(e.at);
        tokens = timedTokens = writeMs = waitMs = 0;
      } else if (e.type === "usage") {
        tokens += e.output;
        if (e.writeMs !== undefined && e.role === "main") {
          timedTokens += e.output;
          writeMs += e.writeMs;
          waitMs += e.waitMs ?? 0;
        }
      } else if (e.type === "assistant" && from) {
        const seconds = Math.max(0, (Date.parse(e.at) - from) / 1000);
        const tps = timedTokens && writeMs > 200 ? timedTokens / (writeMs / 1000) : tokens && seconds > 0.2 ? tokens / seconds : undefined;
        out.set(e.seq, { seconds, tokens, ...(tps ? { tps } : {}), ...(waitMs > 1500 ? { wait: waitMs / 1000 } : {}) });
        from = Date.parse(e.at);
        tokens = timedTokens = writeMs = waitMs = 0;
      }
    }
    return out;
  }, [events]);

  /** The last main model call's prompt tokens and cache hits, for the context panel. */
  const lastMainCall = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]!;
      if (e.type === "usage" && e.role === "main") return { input: e.input, ...(e.cached !== undefined ? { cached: e.cached } : {}) };
    }
    return undefined;
  }, [events]);
  /** Tokens per answer (model, in/out, prompt cache) for the token line under each answer. */
  const tokensByAnswer = useMemo(() => answerTokens(events), [events]);
  /** Tool results the user pinned (always sent to the model in full). */
  const pinnedResults = useMemo(() => pinnedCalls(events), [events]);
  /** The last main call's prompt size: the composer's context ring. */
  const ctxUsed = useMemo(() => chatStatus(events).context, [events]);
  // The last answer whose call carried a picture: offer to carry on without it (chat-status.ts imageForkAt).
  const imageFork = useMemo(() => imageForkAt(events), [events]);
  const sources = useMemo(() => answerSources(events), [events]);

  const byCall = useMemo(() => {
    const m = new Map<string, Ev<"tool_result">>();
    for (const e of events) if (e.type === "tool_result") m.set(e.callId, e);
    return m;
  }, [events]);
  const approvalResults = useMemo(() => new Map(events.filter((e): e is Ev<"approval_result"> => e.type === "approval_result").map((e) => [e.requestId, e])), [events]);
  // The agent's tool calls between two messages are folded into one "activity" line, like Claude's.
  // Answer versions ("another answer"): each user message's answers, split where it was written again; one is shown.
  const [chosenVersion, setChosenVersion] = useState<Record<number, number>>({});
  const versions = useMemo(() => {
    const total = new Map<number, number>();
    let user = 0;
    // A steered message (sent during a turn, chat-queue.ts) belongs to that turn: it does not start a new one.
    for (const e of events) {
      if (e.type === "user" && !e.steered) {
        user = e.seq;
        total.set(user, 1);
      } else if (e.type === "regenerated" && e.ofUser === user) total.set(user, (total.get(user) ?? 1) + 1);
    }
    const shown: AgentEvent[] = [];
    const lastAnswerOf = new Map<number, number>(); // user seq → seq of the last answer shown for it
    const turnOf = new Map<number, number>(); // answer seq → its user seq
    user = 0;
    let seg = 0;
    for (const e of events) {
      if (e.type === "user" && !e.steered) {
        user = e.seq;
        seg = 0;
      } else if (e.type === "regenerated") {
        if (e.ofUser === user) seg++;
        continue;
      }
      const want = user ? (chosenVersion[user] ?? (total.get(user) ?? 1) - 1) : 0;
      if ((e.type !== "user" || e.steered) && user && seg !== want) continue;
      shown.push(e);
      if (e.type === "assistant" && user) {
        lastAnswerOf.set(user, e.seq);
        turnOf.set(e.seq, user);
      }
    }
    const lastUser = [...events].reverse().find((e) => e.type === "user" && !e.steered)?.seq ?? 0;
    return { shown, total, lastAnswerOf, turnOf, lastUser };
  }, [events, chosenVersion]);
  const blocks = useMemo(() => {
    const out: Array<{ kind: "event"; e: AgentEvent } | { kind: "group"; key: number; steps: Step[] } | { kind: "day"; key: number; day: string }> = [];
    let group: Step[] | null = null;
    // A long chat that crosses days gets a separator above each new day's first message (chat-archive.ts).
    const days = dayBreaks(versions.shown);
    for (const e of versions.shown) {
      if (e.type === "tool_call") {
        if (e.name === "ask_user" || e.name === "request_access") continue; // their question card shows instead
        if (e.name === "set_steps" || e.name === "todo") continue; // the task list card and the Steps pane show the list
        if (!group) {
          group = [];
          out.push({ kind: "group", key: e.seq, steps: group });
        }
        const result = byCall.get(e.callId);
        group.push({ call: e, ...(result ? { result } : {}) });
        continue;
      }
      if (e.type === "tool_result" || e.type === "approval_result" || e.type === "answer" || e.type === "usage" || (e.type === "status" && e.status !== "error")) continue;
      group = null;
      const day = days.get(e.seq);
      if (day) out.push({ kind: "day", key: e.seq, day });
      out.push({ kind: "event", e });
    }
    return out;
  }, [versions, byCall]);

  // The task's steps (the model's set_steps list). The pane opens by itself the first time a list appears in
  // this conversation, on a screen wide enough; closing it is remembered for the conversation.
  const taskSteps = useTaskSteps(events);
  // The agent's live task list (its `todo` tool): a card above the status line, and "3/7" in that line.
  const todo = useMemo(() => todoView(events), [events]);
  const stepsFallback = useMemo(() => {
    const groups = blocks.filter((b): b is { kind: "group"; key: number; steps: Step[] } => b.kind === "group");
    const after = groups.filter((g) => g.key > versions.lastUser);
    return after.map((g) => groupSummary(g.steps)).filter(Boolean).slice(-8);
  }, [blocks, versions.lastUser]);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  // The side chat (audit F3): open, and a question to ask right away (from "/side …").
  const [side, setSide] = useState<{ first?: string } | null>(null);
  const [browserOpen, setBrowserOpen] = useState(false);
  // A page opened in KesherAI's browser from the UI (a fare's private tab, open-in-browser.ts) shows the pane.
  useEffect(() => {
    const show = () => setBrowserOpen(true);
    window.addEventListener(SHOW_BROWSER_EVENT, show);
    return () => window.removeEventListener(SHOW_BROWSER_EVENT, show);
  }, []);
  // An answer's sources (the seq of that answer), shown in the pane column.
  const [sourcesFor, setSourcesFor] = useState<number | null>(null);
  const stepsAuto = useRef("");
  useEffect(() => {
    if (taskSteps.steps.length && taskSteps.current && stepsAuto.current !== id && innerWidth > 760) {
      stepsAuto.current = id;
      setStepsOpen(true);
    }
  }, [taskSteps, id]);
  useEffect(() => {
    setStepsOpen(false);
  }, [id]);

  // The pane column: any of Steps, Files, Context, Coach. Its width is remembered on this device.
  const anyPane = stepsOpen || filesOpen || contextOpen || coachOpen || browserOpen || sourcesFor !== null;
  const closePanes = () => {
    setSourcesFor(null);
    setBrowserOpen(false);
    setStepsOpen(false);
    setFilesOpen(false);
    setContextOpen(false);
    setCoachOpen(false);
  };
  // Two remembered widths on this device: the ordinary panes, and the browser (wider by default, 45% of a wide
  // window, so it is not a narrow strip on a 4K monitor). "Expand" gives the browser most of the window (paneWidth.ts);
  // on a phone it is full screen. Closing the browser pane puts it back.
  const storedWidth = (key: string) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const [panesW, setPanesW] = useState(() => initialPaneWidth(storedWidth("kesher.paneWidth"), innerWidth, false));
  const [browserW, setBrowserW] = useState(() => initialPaneWidth(storedWidth("kesher.browserPaneWidth"), innerWidth, true));
  const [browserWide, setBrowserWide] = useState(false);
  useEffect(() => {
    if (!browserOpen) setBrowserWide(false);
  }, [browserOpen]);
  const paneWidth = browserOpen ? (browserWide ? expandedPaneWidth(innerWidth) : clampPaneWidth(browserW, innerWidth, true)) : panesW;
  const startPaneResize = (e: React.PointerEvent<HTMLElement>) => {
    e.preventDefault();
    const start = e.clientX;
    const from = paneWidth;
    const forBrowser = browserOpen;
    // The column sits at the end of the row: in a right-to-left page that is the left side.
    const sign = getComputedStyle(document.documentElement).direction === "rtl" ? 1 : -1;
    let last = from;
    const move = (ev: PointerEvent) => {
      last = clampPaneWidth(from + (ev.clientX - start) * sign, innerWidth, forBrowser);
      if (forBrowser) {
        setBrowserWide(false);
        setBrowserW(last);
      } else {
        setPanesW(last);
      }
    };
    const end = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", end);
      try {
        localStorage.setItem(forBrowser ? "kesher.browserPaneWidth" : "kesher.paneWidth", String(Math.round(last)));
      } catch {
        // only for this visit
      }
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", end);
  };
  useEffect(() => {
    if (!anyPane) return;
    const key = (e: KeyboardEvent) => {
      if (isShortcut(e, "closePanes")) {
        e.preventDefault();
        closePanes();
      }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [anyPane]);

  // Every finished tool may have changed files: refresh the Files count, and open the panel when a program was built.
  // An undo (one change, or a run's "Undo all") changes files too (found on the PC: the count stayed at 2 after Undo all).
  const toolResults = useMemo(() => events.filter((e) => e.type === "tool_result" || e.type === "undo" || e.type === "undo_run").length, [events]);
  const lastBuild = useMemo(() => [...events].reverse().find((e): e is Ev<"tool_result"> => e.type === "tool_result" && e.name === "build_executable" && e.ok), [events]);
  useEffect(() => {
    void api<{ files: unknown[] }>(`/api/conversations/${id}/files`).then((d) => setFileCount(d.files.length)).catch(() => undefined);
  }, [id, toolResults]);
  useEffect(() => {
    if (lastBuild) setFilesOpen(true);
  }, [lastBuild?.seq]);
  // The chat changed the app's look: show it at once.
  const lastLook = useMemo(() => [...events].reverse().find((e): e is Ev<"tool_result"> => e.type === "tool_result" && e.name === "change_look" && e.ok), [events]);
  useEffect(() => {
    if (lastLook) appearanceChanged();
  }, [lastLook?.seq]);
  const answers = useMemo(() => new Map(events.filter((e): e is Ev<"answer"> => e.type === "answer").map((e) => [e.questionId, e])), [events]);
  // The gate's cards (chat/gate-view.ts): each ack line and plan card sits at its first event with its newest state;
  // the question re-sent by "answer with the big model" and the quick answer it replaced are not drawn.
  const gate = useMemo(() => {
    const acks = foldAcks(events);
    return { acks, plans: foldPlans(events), hidden: gateHidden(events), asked: bigAsked(events), inputs: gateInputs(events), newestAck: [...acks.values()].at(-1)?.firstSeq };
  }, [events]);

  /** After adding an Unreal project that is not connected yet: offer the right way to connect it. */
  const [unrealSetup, setUnrealSetup] = useState<{ path: string; engine: string; msg?: string } | null>(null);
  // The + menu's attachments: the same hook in every chat box (start screen, chat, code start).
  const attachments = useChatAttach({
    convId: id,
    insert: (txt) => setInput((v) => `${v}${v && !v.endsWith("\n") ? "\n" : ""}${txt}`),
    onError: setError,
    onProject: (r) => {
      if (r.kind === "unreal" && !r.connected) setUnrealSetup({ path: r.path, engine: r.engine ?? "" });
    },
  });
  // A shared chat with replies: its guests see that the owner is typing (chat/ShareReplies.tsx).
  useOwnerTyping(id, input, conv?.kind === "chat" && !!conv.projectId && !conv.incognito);
  const resume = (dismiss: boolean) => {
    setConv((c) => (c ? { ...c, interruptedAt: undefined, interruptedWhy: undefined } : c));
    void api(`/api/conversations/${id}/resume`, { method: "POST", body: { dismiss } }).catch((e: Error) => setError(e.message));
  };
  if (!conv) return <div className="page">{error ? <p className="error">{error}</p> : <p className="muted">…</p>}</div>;

  const busy = info?.status === "running" || info?.status === "waiting";
  // The header's pill while a task with a step list runs (board DesktopRedesignChat).
  const stepAt = Math.min(taskSteps.steps.filter((x) => x.status === "done").length + 1, taskSteps.steps.length);
  const stepLine = busy && taskSteps.current && stepAt ? (getLocale() === "he" ? `רץ · שלב ${stepAt} מתוך ${taskSteps.steps.length}` : `Running · step ${stepAt} of ${taskSteps.steps.length}`) : "";
  // Code sessions open with the IDE panel on a wide screen; on a phone the chat comes first (the IDE button opens it).
 // Which buttons the bar shows: the chat's own choice, Settings' default, or the built-in one; an open pane keeps its button.
  const show = (key: string, open = false) => open || barShows(key, conv.kind, conv.bar, barDefaults);
  const showIde = ideOpen ?? (conv.kind === "code" && !(typeof matchMedia === "function" && matchMedia("(max-width: 700px)").matches));
  // The server titles a conversation from its first message; the sidebar list has the latest title.
  const title = conversations.find((c) => c.id === id)?.title ?? conv.title;
  // The persona's opening suggestions, for an empty chat (a click puts one in the message box).
  const starters = personas.find((p) => p.id === conv.personaId)?.starters;
  // "Investigate": the model looks into what went wrong with KesherAI's own doctor (state and fault log).
  const investigate = async (stopFirst = false) => {
    setError("");
    try {
      if (stopFirst) await api(`/api/conversations/${id}/stop`, { method: "POST" });
      await api(`/api/conversations/${id}/messages`, { method: "POST", body: { text: L("משהו השתבש כאן. חקור את התקלה: השתמש ב-kesher_doctor (לצ'אט הזה ובכלל), מצא את הסיבה, ואמור לי במילים פשוטות מה קרה ומה אפשר לעשות.", "Something went wrong here. Investigate the fault: use kesher_doctor (for this chat and in general), find the cause, and tell me in plain words what happened and what can be done.") } });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  // The chat's own `/` commands (shown first in the `/` menu; Open WebUI 0.11 and Claude Code have the same).
  const slashCommands: SlashCommand[] = [
    { command: "compact", title: L("לסכם את החלק המוקדם ולפנות מקום בהקשר", "Summarise the earlier part to free the context") },
    { command: "fork", title: L("להמשיך בעותק של הצ'אט מכאן", "Carry on in a copy of this chat from here") },
    { command: "model", title: L("להחליף מודל (למשל /model qwen)", "Switch the model (e.g. /model qwen)"), arg: true },
    { command: "new", title: L("צ'אט חדש", "A new chat") },
    { command: "status", title: L("המודל, ההקשר והטוקנים עד עכשיו", "The model, the context and the tokens so far") },
    { command: "goal", title: L("להמשיך עד שהמטרה הושגה", "Keep going until the goal is reached"), arg: true },
    { command: "side", title: L("שאלה בצד, שלא נכנסת לצ'אט", "A question on the side that stays out of the chat"), arg: true },
  ];
  /**
   * Stops the running answer.
   *
   * @param after - With messages waiting: `next` sends the first one when it stops, `clear` removes them all.
   */
  const stopTurn = (after?: StopAfter) => {
    setStopAsk(false);
    setStopAsked(Date.now());
    void api(`/api/conversations/${id}/stop`, { method: "POST", ...(after ? { body: { after } } : {}) }).then(() => setTimeout(() => setResync((n) => n + 1), 1500));
  };

  /**
   * Sends what is in the message box (or runs its slash command).
   *
   * @param alt - Sent with Alt+Enter: while the chat works it steers the running turn whatever the Queue / Steer switch.
   */
  const send = async (alt = false) => {
    // "@antigravity …": the outside agent as a sub-agent, started by the user only (never by the lead agent).
    const outside = /^\s*@(antigravity|agy)\s+([\s\S]+)$/i.exec(input);
    if (outside && conv.kind === "code") {
      setInput("");
      setError("");
      await api(`/api/conversations/${id}/helpers`, { method: "POST", body: { kind: "external", task: outside[2]!.trim() } }).catch((e: Error) => setError(e.message));
      return;
    }
    // "/compact", "/fork", "/new" and "/model …": run here; nothing is sent to the model.
    const cmd = /^\/(compact|fork|new|model)(?:\s+([\s\S]*))?$/i.exec(input.trim());
    if (cmd) {
      const name = cmd[1]!.toLowerCase();
      const arg = (cmd[2] ?? "").trim();
      setInput("");
      setError("");
      if (name === "new") {
        location.hash = conv.kind === "code" ? "#/code" : "#/";
      } else if (name === "fork") {
        const seq = events.at(-1)?.seq;
        if (seq) await branchAt(seq);
      } else if (name === "compact") {
        await compactNow();
      } else {
        const options = modelOptions.filter((m) => !m.id.startsWith("agent/"));
        const q = arg.toLowerCase();
        const hit = q ? options.find((m) => (m.name || m.id).toLowerCase() === q) ?? options.find((m) => `${m.name} ${m.id}`.toLowerCase().includes(q)) : undefined;
        if (!hit) toast(q ? L(`אין מודל בשם "${arg}". אפשר לבחור מהרשימה עם @.`, `No model called "${arg}". Pick one with @.`) : L("כתוב אחרי /model חלק מהשם, למשל /model qwen.", "Type part of a name after /model, e.g. /model qwen."));
        else {
          await patch({ modelId: hit.id });
          toast(L(`עברנו ל-${shortModelName(hit.name || hit.id)}.`, `Switched to ${shortModelName(hit.name || hit.id)}.`));
        }
      }
      return;
    }
    // "/goal …": keep going until it is done (checked each time the agent stops); "/goal" alone stops it.
    const goal = /^\/goal(?:\s+([\s\S]*))?$/i.exec(input.trim());
    if (goal) {
      setInput("");
      setError("");
      await api(`/api/conversations/${id}/goal`, { method: "POST", body: { goal: goal[1] ?? "" } }).catch((e: Error) => setError(e.message));
      return;
    }
    // "/status": the model, the context the last call used and the tokens so far, as one line; nothing is sent.
    if (/^\/status$/i.test(input.trim())) {
      setInput("");
      const st = chatStatus(events);
      const model = models.find((m) => m.id === conv.modelId)?.name ?? conv.modelId;
      toast(L(`${model} · הקשר: ${kTokens(st.context)} טוקנים · סה״כ ${kTokens(st.input)} נכנסו, ${kTokens(st.output)} יצאו (${st.calls} קריאות)`, `${model} · context: ${kTokens(st.context)} tokens · in total ${kTokens(st.input)} in, ${kTokens(st.output)} out (${st.calls} calls)`));
      return;
    }
    // "/side …" (or "/btw …"): a question on the side that does not enter the chat.
    const aside = /^\/(?:side|btw)(?:\s+([\s\S]*))?$/i.exec(input.trim());
    if (aside) {
      setInput("");
      setSide(aside[1]?.trim() ? { first: aside[1].trim() } : {});
      return;
    }
    let text = expandSlash(input.trim());
    // While the agent works, the message joins the queue and goes when it is free (or steers: chat-queue.ts).
    if (!text) return;
    // The model's service may train on it: keys, passwords and personal info are found first, and the user chooses
    // (hide and send, another model, cancel). The server hides what is left either way (privacy.tsx).
    if (!conv.auto) {
      const choice = await guardBeforeSend(conv.modelId, text, models);
      if (choice === null) return;
      if (choice?.kind === "hide") text = choice.text;
      else if (choice?.kind === "model") {
        await patch({ modelId: choice.modelId });
        toast(L(`עברנו ל-${shortModelName(choice.modelId)}.`, `Switched to ${shortModelName(choice.modelId)}.`));
      }
    }
    setInput("");
    setError("");
    const steer = wantsSteer({ busy, mode: qMode, alt, ...(info?.canSteer === false ? { canSteer: false } : {}) });
    if (busy && (alt || qMode === "steer") && !steer) toast(L("את הסוכן הזה אי אפשר לכוון באמצע: ההודעה נכנסה לתור ותישלח אחרי התשובה.", "This agent can't be steered mid-answer: the message is queued and goes after the answer."));
    try {
      await api(`/api/conversations/${id}/messages`, { method: "POST", body: { text: `${text}${blueprintContext(bpPath)}${await takeFrameLine(id)}`, ...(web ? { web: true } : {}), ...(steer ? { steer: true } : {}) } });
      void refreshLibrary().catch(() => undefined);
      // "@claude-code …": the message went to the chat as usual, and a task for that agent joins its line.
      if (text.includes("@")) void queueMention(text, helpers.agents.map((a) => a.name)).catch((e: Error) => toast(e.message));
    } catch (e) {
      setError((e as Error).message);
      setInput(text);
    }
  };
  /** "/compact" and the context ring's Compact: the earlier part becomes a summary the model reads (pins stay). */
  const compactNow = async () => {
    toast(L("מסכם את החלק המוקדם…", "Summarising the earlier part…"));
    await api<{ summary: string }>(`/api/conversations/${id}/compact`, { method: "POST" }).then(
      () => toast(L("סוכם. המודל קורא עכשיו את הסיכום ואת ההודעה האחרונה; כל השיחה נשארת כאן.", "Done. The model now reads the summary and the last message; the whole chat stays here.")),
      (e: Error) => setError(e.message),
    );
  };
  const patch = async (body: Partial<{ title: string; modelId: string; mode: PermissionMode; team: Teammate[]; group: string[]; personaId: string | null; web: WebPrefs | null; bar: Record<string, boolean>; thinking: ThinkingLevel | null; debate: "on" | "off" | null; runOn: string | null; auto: boolean; gate: boolean }>) => {
    await api(`/api/conversations/${id}`, { method: "PATCH", body }).catch((e: Error) => setError(e.message));
    const { personaId, web: webPrefs, thinking, debate, runOn, ...rest } = body;
    const next = { ...conv, ...rest };
    if (thinking !== undefined) {
      delete next.thinking;
      if (thinking) next.thinking = thinking;
    }
    if (debate !== undefined) {
      delete next.debate;
      if (debate) next.debate = debate;
    }
    if (runOn !== undefined) {
      delete next.runOn;
      if (runOn) next.runOn = runOn;
    }
    if (personaId !== undefined) {
      delete next.personaId;
      if (personaId) next.personaId = personaId;
    }
    if (webPrefs !== undefined) {
      delete next.web;
      if (webPrefs) next.web = webPrefs;
    }
    setConv(next);
    await refreshLibrary().catch(() => undefined);
  };
  /** Opens a branch at an event; with text, the user's message there is replaced by it. */
  const branchAt = async (seq: number, text?: string) => {
    try {
      const b = await api<{ id: string }>(`/api/conversations/${id}/branch`, { method: "POST", body: { seq, ...(text !== undefined ? { text } : {}) } });
      setEditingSeq(null);
      await refreshLibrary().catch(() => undefined);
      location.hash = `#/c/${b.id}`;
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const remove = async () => {
    if (await deleteChatForever(conv)) location.hash = "#/";
  };
  const archive = async () => {
    await setArchived(id, true).catch((e: Error) => setError(e.message));
    location.hash = "#/";
  };

  const modelOptions: ModelInfo[] = models.some((m) => m.id === conv.modelId)
    ? models
    : [{ id: conv.modelId, name: conv.modelId, providerId: "", providerModelId: "", category: "chat", location: "local" }, ...models];

  const cloudModel = pickCloudModel(models, conv.modelId);

  const lastAnswer = [...events].reverse().find((e): e is Ev<"assistant"> => e.type === "assistant");
  return (
    <>
      {askPhoto && (
        <div className="photo-ask card row">
          <span className="grow">{t("photoAsk")}</span>
          <button type="button" className="primary" onClick={() => { setAskPhoto(false); attachments.takePhoto(); }}>{t("photoTake")}</button>
          <button type="button" className="as-link" onClick={() => setAskPhoto(false)}>✕</button>
        </div>
      )}
      {attachments.elements}
      {voice && (
        <VoiceMode
          chatId={id}
          busy={busy}
          approvals={info?.pendingApprovals ?? []}
          approvalCards={events
            .filter((e): e is Ev<"approval_request"> => e.type === "approval_request" && !!info?.pendingApprovals.includes(e.requestId))
            .map((e) => (e.control ? <ControlApproval key={e.seq} convId={id} ev={e} pending /> : <ApprovalCard key={e.seq} convId={id} ev={e} pending />))}
          {...(lastAnswer ? { answer: { seq: lastAnswer.seq, text: lastAnswer.text } } : {})}
          live={Object.values(streaming).at(-1) ?? ""}
          onSend={async (text, brief, cutOff) => {
            // brief: a voice turn the main model answers itself (no small voice model), asked to answer short.
            await api(`/api/conversations/${id}/messages`, { method: "POST", body: { text, ...(brief ? { voice: true, ...(cutOff ? { voiceCut: cutOff } : {}) } : {}) } });
          }}
          onClose={() => setVoice(false)}
        />
      )}
      {reportOpen && <ReportDialog chat={id} onClose={() => setReportOpen(false)} />}
      {approvalsOpen &&
        createPortal(
          <div className="dialog-backdrop" role="presentation" onClick={() => setApprovalsOpen(false)}>
            <div className="dialog card stack" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
              <PermissionsSection conversationId={conv.id} modelId={conv.modelId} />
              <button type="button" style={{ alignSelf: "end" }} onClick={() => setApprovalsOpen(false)}>{getLocale() === "he" ? "סגור" : "Close"}</button>
            </div>
          </div>,
          document.body,
        )}
      {/* The page's heading for screen readers (the title shows in the top bar). */}
      <h1 className="sr-only">{title}</h1>
      {slot && createPortal(
        editingTitle ? (
          <form className="bar-rename" onSubmit={(e) => { e.preventDefault(); setEditingTitle(false); void patch({ title: (e.currentTarget.elements.namedItem("title") as HTMLInputElement).value }); }}>
            <input name="title" defaultValue={title} autoFocus aria-label={t("rename")} onBlur={() => setEditingTitle(false)} onKeyDown={(e) => e.key === "Escape" && setEditingTitle(false)} />
          </form>
        ) : (
          <Menu
            className="bar-conv"
            popClassName="bar-pop"
            triggerClassName="bar-title"
            aria-label={t("convMenu")}
            open={titleMenu}
            onOpenChange={setTitleMenu}
            trigger={<>
              <span className="bar-title-text" dir="auto">{conv.kind === "code" ? "</> " : ""}{title}</span>
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="m3 4.5 3 3 3-3" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </>}
          >
            <MenuItem icon="✎" onSelect={() => setEditingTitle(true)}>{t("rename")}</MenuItem>
            {info?.workspace && desktop()?.openPath && <MenuItem icon="📁" onSelect={() => void desktop()!.openPath!(info.workspace!)}>{t("openFolder")}</MenuItem>}
            <MenuItem icon="🛡" onSelect={() => setApprovalsOpen(true)}>{getLocale() === "he" ? "אישורים בצ'אט" : "Approvals in this chat"}</MenuItem>
            <MenuSeparator />
            <MenuItem icon="⬇" onSelect={() => exportChat(conv.id, "md")}>{getLocale() === "he" ? "ייצוא ל-Markdown" : "Export as Markdown"}</MenuItem>
            <MenuItem icon="⬇" onSelect={() => exportChat(conv.id, "pdf")}>{getLocale() === "he" ? "ייצוא ל-PDF" : "Export as PDF"}</MenuItem>
            {!conv.incognito && <MenuItem icon="🎨" onSelect={() => openChatCanvas(conv.id)}>{getLocale() === "he" ? "קנבס" : "Canvas"}</MenuItem>}
            <MenuItem icon="💭" onSelect={() => setSide({})}>{getLocale() === "he" ? "צ׳אט צד" : "Side chat"}</MenuItem>
            {!conv.incognito && <MenuItem icon="🔗" onSelect={() => setSharing(true)}>{getLocale() === "he" ? "שיתוף…" : "Share…"}</MenuItem>}
            <MenuSeparator />
            {/* Archive instead of delete (chat-archive.ts); the Archived page restores it or deletes it for good. */}
            {conv.archived
              ? <MenuItem icon="↩" onSelect={() => void setArchived(id, false).then(() => setConv({ ...conv, archived: false }), (e: Error) => setError(e.message))}>{L("להחזיר מהארכיון", "Restore from the archive")}</MenuItem>
              : <MenuItem icon="🗄" onSelect={() => void archive()}>{L("העברה לארכיון", "Archive")}</MenuItem>}
            <MenuItem icon="🗑" danger onSelect={() => void remove()}>{t("delete")}</MenuItem>
          </Menu>
        ),
        slot,
      )}
      {sharing && <ShareDialog convId={conv.id} onClose={() => setSharing(false)} />}
      {side && <SideChat convId={conv.id} {...(side.first ? { first: side.first } : {})} onClose={() => setSide(null)} />}
      <div className="topbar conv-tools" data-conv-kind={conv.kind}>
        <ChatBarButton kind={conv.kind} bar={conv.bar} onChange={(bar) => void patch({ bar: bar ?? {} })} />
        {show("team", (conv.team ?? []).length > 0) && <TeamButton team={conv.team ?? []} models={models} onChange={(team) => void patch({ team })} />}
        {conv.kind === "chat" && show("group", (conv.group ?? []).length > 0) && <GroupButton group={conv.group ?? []} onChange={(group) => void patch({ group })} />}
        <TimersButton convId={conv.id} />
        <DeviceBadge convId={conv.id} />
        <BackgroundCommandsRow convId={conv.id} />
        <ScheduledButton convId={conv.id} />
        {!conv.incognito && <CanvasButton convId={conv.id} events={events.length} />}
        {pluginUi.panels.map((x) => {
          const key = `${x.pluginId}/${x.id}`;
          if (!show("plugins", openPanel === key)) return null;
          return <button key={key} type="button" className={openPanel === key ? "on" : ""} aria-pressed={openPanel === key} onClick={() => setOpenPanel(openPanel === key ? "" : key)}>{x.title}</button>;
        })}
        {/* Steps: an icon (a checklist) with the count beside it, like the pane buttons in Claude's title bar. */}
        {show("steps", stepsOpen) && <button type="button" className={`pane-btn${stepsOpen ? " on" : ""}`} aria-pressed={stepsOpen} onClick={() => setStepsOpen(!stepsOpen)} aria-label={stepLine || (getLocale() === "he" ? "שלבים" : "Steps")} title={getLocale() === "he" ? "שלבים: שלבי המשימה שהמודל עובד עליה" : "Steps: the steps of the task the model is working on"}>
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
            <path d="M2.6 4.6l1.3 1.3 2.3-2.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
            <path d="M2.6 10.1l1.3 1.3 2.3-2.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
            <circle cx="4.3" cy="15" r="1.5" stroke="currentColor" strokeWidth="1.4" fill="none" />
            <path d="M9 4.6h6.4M9 10h6.4M9 15h6.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          {taskSteps.steps.length > 0 && taskSteps.current && <span className="pane-btn-count">{taskSteps.steps.filter((x) => x.status === "done").length}/{taskSteps.steps.length}</span>}
          {stepLine && <span className="step-run">● {stepLine}</span>}
        </button>}
        {/* Browser: KesherAI's own browser, which the model uses while you watch (opens by itself when it does). */}
        {show("browser", browserOpen) && <button type="button" className={`pane-btn${browserOpen ? " on" : ""}`} aria-pressed={browserOpen} onClick={() => setBrowserOpen(!browserOpen)} aria-label={getLocale() === "he" ? "דפדפן" : "Browser"} title={getLocale() === "he" ? "דפדפן: הדפדפן של KesherAI, שבו המודל פותח דפים ואתם רואים" : "Browser: KesherAI's own browser, where the model opens pages while you watch"}>
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
            <rect x="1.8" y="2.8" width="14.4" height="12.4" rx="2" stroke="currentColor" strokeWidth="1.5" fill="none" />
            <path d="M1.8 6.4h14.4" stroke="currentColor" strokeWidth="1.5" />
            <circle cx="4.2" cy="4.6" r="0.7" fill="currentColor" />
            <circle cx="6.3" cy="4.6" r="0.7" fill="currentColor" />
          </svg>
        </button>}
        {show("coach", coachOpen) && <button type="button" className={coachOpen ? "on" : ""} aria-pressed={coachOpen} onClick={() => setCoachOpen(!coachOpen)} title={t("coachHint")}>{t("coach")}</button>}
        {show("context", contextOpen) && <button type="button" className={contextOpen ? "on" : ""} aria-pressed={contextOpen} onClick={() => setContextOpen(!contextOpen)} title={t("contextHint")}>{t("contextNav")}</button>}
        <span className="grow" />
        {info?.canUndo && !busy && (
          <button type="button" onClick={() => void api(`/api/conversations/${id}/undo`, { method: "POST" }).catch((e: Error) => setError(e.message))}>{t("undo")}</button>
        )}
        {(hasUnreal || bpPath) && show("blueprint", bpOpen || !!bpPath) && (
          <button type="button" className={bpOpen ? "on" : ""} aria-pressed={bpOpen} onClick={() => setBpOpen(!bpOpen)} title={getLocale() === "he" ? "חיבור Blueprint של Unreal לצ'אט: לראות, לשנות ולבדוק" : "Connect an Unreal Blueprint to this chat: see, change and test it"}>
            <LineIcon name="nodes" size={15} />Blueprint{bpPath ? ` · ${bpPath.split(".").pop()}` : ""}
          </button>
        )}
        {show("workspace", showIde) && (
          <button type="button" className={showIde ? "on" : ""} aria-pressed={showIde} onClick={() => setIdeOpen(!showIde)} title={t("workspaceHint")}>
            {t("workspace")}
          </button>
        )}
        {show("files", filesOpen) && (
          <button type="button" className={filesOpen ? "on" : ""} aria-pressed={filesOpen} onClick={() => setFilesOpen(!filesOpen)}>
            {t("files")}{fileCount ? ` (${fileCount})` : ""}
          </button>
        )}
      </div>
      {conv.kind === "code" && info?.workspace && <div className="workspace-bar mono" dir="ltr">{info.workspace}</div>}
      {conv.importedFrom && conv.importedFrom !== "phone" && (
        <div className="imported-bar muted small">{L(`יובא מ-${IMPORT_NAMES[conv.importedFrom] ?? conv.importedFrom}`, `Imported from ${IMPORT_NAMES[conv.importedFrom] ?? conv.importedFrom}`)} · {new Date(conv.createdAt).toLocaleDateString(getLocale() === "he" ? "he-IL" : undefined, { day: "numeric", month: "short", year: "numeric" })}</div>
      )}
      {(conv.branchOf || branches.length > 0) && (
        <div className="branch-bar">
          {conv.branchOf && <span>⑂ {t("branchOf")} <a href={`#/c/${conv.branchOf.id}`} dir="auto">{conv.branchOf.title}</a></span>}
          {branches.length > 0 && (
            <span>
              {t("branches")}: {branches.map((b, i) => <a key={b.id} href={`#/c/${b.id}`} dir="auto">{i ? ", " : ""}{b.title}</a>)}
            </span>
          )}
        </div>
      )}
      {openPanel && (() => {
        const panel = pluginUi.panels.find((x) => `${x.pluginId}/${x.id}` === openPanel);
        return panel ? <div className="plugin-panel"><PluginFrame pluginId={panel.pluginId} file={panel.file} title={panel.title} conversationId={id} onInsertPrompt={setInput} uses={panel.uses ?? []} /></div> : null;
      })()}
      {bpOpen && (
        <BlueprintChatPanel
          convId={id}
          busy={busy}
          refresh={busy ? 0 : events.length}
          onChange={setBpPath}
          onSend={(text) => void api(`/api/conversations/${id}/messages`, { method: "POST", body: { text: `${text}${blueprintContext(bpPath)}` } }).catch((e: Error) => setError(e.message))}
        />
      )}

      <div className={`conv-split ${showIde ? "with-ide" : ""}`}>
      <div className="chat">
        {/* For screen readers: the history is a log that is not read aloud while it streams (a live region on it
            re-read the answer on every word); one short line says what is happening instead. */}
        <ChatStatus status={info?.status} waiting={(info?.pendingApprovals.length ?? 0) > 0} stopAsked={stopAsked} />
        <div className="messages" role="log" aria-live="off" aria-busy={info?.status === "running"} aria-label={getLocale() === "he" ? "היסטוריית השיחה" : "Chat history"} tabIndex={0}>
          {conv.kind === "code" && <SessionEnvBar convId={id} />}
          {conv.incognito && <p className="muted small incognito-note">👻 {getLocale() === "he" ? "צ'אט בלי זיכרון: לא קורא ולא שומר זיכרון, ולא מופיע בחיפוש." : "Incognito: no memory read or filed, left out of search."}</p>}
          {events.length === 0 && (
            <p className="muted empty">{conv.kind === "code" ? t("emptyCode", { folder: info?.workspace ?? "" }) : t("emptyChat")}</p>
          )}
          {events.length === 0 && !!starters?.length && (
            <div className="persona-starters">
              {starters.map((s) => <button key={s} type="button" dir="auto" onClick={() => setInput(s)}>{s}</button>)}
            </div>
          )}
          {blocks.length > shownBlocks && (
            <button type="button" className="show-earlier" onClick={() => setShownBlocks((n) => n + 150)}>
              {getLocale() === "he" ? `הצג הודעות קודמות (${blocks.length - shownBlocks})` : `Show earlier messages (${blocks.length - shownBlocks})`}
            </button>
          )}
          <ChatLiveContext.Provider value={{ convId: id, events, progress: jobProgress, busy }}>
          {blocks.slice(-shownBlocks).map((b, i) => {
            const bi = Math.max(0, blocks.length - shownBlocks) + i;
            if (b.kind === "day") return <div key={`d${b.key}`} className="day-sep" role="separator"><span>{dayLabel(b.day, new Date(), getLocale() === "he")}</span></div>;
            if (b.kind === "group") {
              return (
                <ActivityGroup
                  key={`g${b.key}`}
                  steps={b.steps}
                  // Live while the agent works and this group has a step still running (an approval card can come
                  // after the group, so "the last block" missed a build that was running after its approval).
                  live={busy && (bi === blocks.length - 1 || b.steps.some((st) => !st.result))}
                  convId={id}
                  // Videos and songs a surface card shows are not drawn a second time as a MadeMedia player.
                  surfaced={new Set(b.steps.flatMap((st) => { const it = st.result ? itemFromResult(surfaces, st.call.name, st.result.ok, st.result.output, resultExtra(st.result)) : undefined; return it && (it.kind === "video" || it.kind === "audio") ? [it.id] : []; }))}
                  renderStep={(s, acted) => s.call.name === "ask_user" ? null : <ToolCard call={s.call} {...(s.result ? { result: s.result } : {})} {...(acted ? { acted } : {})} convId={id} pinned={pinnedResults.has(s.call.callId)} />}
                  liveOutput={liveOut}
                  // A delegate call's sub-agents show as their own cards under the group, not folded inside it.
                  after={[
                    // A plan (2+ sub-agents for one job, or a deep research) is one Plan card after the call that began it.
                    ...b.steps.flatMap((st) => (st.call.name === "delegate" || st.call.name === "deep_research" ? plans.filter((v) => v.callId === st.call.callId) : [])).map((v) => <PlanCard key={v.plan.id} view={v} convId={id} busy={busy} />),
                    ...b.steps.flatMap((st) => (st.call.name === "delegate" ? helpers.runs.filter((r) => r.callId === st.call.callId && !r.plan) : [])).map((r) => <HelperCard key={r.id} run={r} convId={id} />),
                    // An item a tool wrote or opened (a document, sheet, deck…; surfaces.ts): one card per item (its last edit in the group), Open beside the chat.
                    ...[...new Map(b.steps.flatMap((st) => {
                      const it = st.result ? itemFromResult(surfaces, st.call.name, st.result.ok, st.result.output, resultExtra(st.result)) : undefined;
                      const title = typeof st.call.input.title === "string" ? st.call.input.title : undefined;
                      const diff = st.result?.diff;
                      return it ? [[`${it.surface}:${it.id}`, { ...it, convId: id, ...(title ? { title } : {}), ...(diff && it.surface === "code" ? { diff } : {}) }] as const] : [];
                    })).values()].map((it) => <SurfaceCard key={`${it.surface}:${it.id}:${it.ver ?? 0}`} item={it} live={busy} {...(it.surface === "remote-control" && cloudModel ? { onCloud: () => void patch({ modelId: cloudModel.id }), cloudName: cloudModel.name } : {})} />),
                    // A chat file the agent opened with open_in_chat: Open in chat (or the install offer when its tool is off).
                    ...b.steps.flatMap((st) => {
                      const f = st.result ? openedFile(st.call.name, st.result.ok, st.result.output) : undefined;
                      return f ? [<SurfaceOpenCard key={`open:${st.call.callId}`} convId={id} path={f} live={busy} />] : [];
                    }),
                  ]}
                />
              );
            }
            const e = b.e;
            if (gate.hidden.has(e.seq)) return null;
            switch (e.type) {
              case "user":
                return editingSeq === e.seq ? (
                  <form key={e.seq} className="msg user editing" onSubmit={(ev) => { ev.preventDefault(); void branchAt(e.seq, editText); }}>
                    <textarea dir="auto" autoFocus rows={Math.min(10, editText.split("\n").length + 1)} value={editText} onChange={(ev) => setEditText(ev.target.value)} />
                    <div className="row">
                      <span className="muted small">{t("editBranchHint")}</span>
                      <span className="grow" />
                      <button type="button" onClick={() => setEditingSeq(null)}>{t("cancel")}</button>
                      <button type="submit" className="primary" disabled={!editText.trim()}>{t("send")}</button>
                    </div>
                  </form>
                ) : (
                  <div key={e.seq} className={GUEST_LABEL.test(e.text) ? "msg user from-guest" : "msg user"} dir="auto" data-seq={e.seq}>
                    {(() => {
                      // A guest's message in a shared chat ("Allow replies", core shared-chat.ts): who wrote it.
                      const guest = GUEST_LABEL.exec(e.text)?.[1];
                      return guest ? <span className="guest-tag">👤 {L(`אורח: ${guest}`, `Guest: ${guest}`)}</span> : <h2 className="sr-only">{L("ההודעה שלך", "You")}</h2>;
                    })()}
                    {e.steered && <span className="steered-tag small">↪ {L("נשלחה בזמן העבודה ונכנסה לתשובה", "Sent while it worked, joined the answer")}</span>}
                    {(() => {
                      // Attached files as chips that open a preview (the "[Attached: …]" lines stay in the message for the model).
                      // A guest message the owner deleted (core shared-chat.ts REMOVED), in the owner's language.
                      if (GUEST_LABEL.test(e.text) && e.text.replace(GUEST_LABEL, "") === "(removed by the owner)") return <span className="muted guest-removed">{L("(ההודעה נמחקה)", "(removed by the owner)")}</span>;
                      const { body, files } = splitAttachments(e.text.replace(GUEST_LABEL, ""));
                      return files.length ? <>{body}<AttachmentChips convId={id} files={files} /></> : e.text.replace(GUEST_LABEL, "");
                    })()}
                    {gate.inputs.has(e.seq) && <GateInputToggle text={gate.inputs.get(e.seq)!} />}
                    {e.text.includes("@") && !GUEST_LABEL.test(e.text) && <Suspense fallback={null}><MentionFollow text={e.text} /></Suspense>}
                    {(() => {
                      // Edited versions of this message (each edit is a branch chat): ‹ n/m › switches in place.
                      const v = messageVersions(conv, e.seq, conversations);
                      if (v.ids.length < 2) return null;
                      return (
                        <span className="msg-versions" role="group" aria-label={L("גרסאות ההודעה", "Versions of this message")}>
                          <button type="button" className="say-btn" disabled={v.at === 0} aria-label={t("prevVersion")} onClick={() => openVersion(v.ids[v.at - 1]!, e.seq)}>‹</button>
                          <span className="muted small" dir="ltr">{v.at + 1}/{v.ids.length}</span>
                          <button type="button" className="say-btn" disabled={v.at === v.ids.length - 1} aria-label={t("nextVersion")} onClick={() => openVersion(v.ids[v.at + 1]!, e.seq)}>›</button>
                        </span>
                      );
                    })()}
                    {!busy && <span className="msg-tools"><button type="button" className="msg-tool" title={t("editMessage")} aria-label={t("editMessage")} onClick={() => { setEditingSeq(e.seq); setEditText(e.text.replace(/\n*\[[^\]\n]+: [^\]\n]+\]\s*$/g, "")); }}><LineIcon name="pencil" size={14} /></button></span>}
                  </div>
                );
              case "assistant":
                return (
                  <div key={e.seq} className="msg">
                    <h2 className="sr-only">{L("תשובה", "Answer")}</h2>
                    {e.original ? <TranslatedText text={e.text} original={e.original} render={(text) => <RichText text={text} />} /> : <RichText text={e.text} />}
                    {e.by === "gate" && <QuickAnswerBar convId={id} seq={e.seq} asked={gate.asked.has(e.seq)} busy={busy} />}
                    {(() => {
                      const docs = namedDocuments(e.text);
                      return docs.length ? <AttachmentChips convId={id} files={docs} /> : null;
                    })()}
                    {voicePart && <SpeakButton text={e.text} />}
                    {!busy && <button type="button" className="say-btn branch-btn" title={t("branchHere")} aria-label={t("branchHere")} onClick={() => void branchAt(e.seq)}><LineIcon name="branch" size={15} /></button>}
                    {!busy && e.seq === imageFork && (
                      <button type="button" className="chip img-fork" title={L("שיחה חדשה מכאן עם הניתוח בלבד: התמונה לא נשלחת שוב בכל הודעה, כך שזה זול ומהיר יותר", "A new chat from here with the analysis only: the picture is not sent again with every message, so it is cheaper and faster")} onClick={() => void branchAt(e.seq)}>
                        <LineIcon name="branch" size={14} />
                        <span>{L("להמשיך בלי התמונה", "Continue without the picture")}</span>
                      </button>
                    )}
                    {(() => {
                      const u = versions.turnOf.get(e.seq);
                      if (!u || versions.lastAnswerOf.get(u) !== e.seq) return null;
                      const total = versions.total.get(u) ?? 1;
                      const cur = chosenVersion[u] ?? total - 1;
                      return (
                        <span className="answer-versions">
                          {total > 1 && (
                            <>
                              <button type="button" className="say-btn" disabled={cur === 0} aria-label={t("prevVersion")} onClick={() => setChosenVersion({ ...chosenVersion, [u]: cur - 1 })}>‹</button>
                              <span className="muted small" dir="ltr">{cur + 1}/{total}</span>
                              <button type="button" className="say-btn" disabled={cur === total - 1} aria-label={t("nextVersion")} onClick={() => setChosenVersion({ ...chosenVersion, [u]: cur + 1 })}>›</button>
                            </>
                          )}
                          {!busy && u === versions.lastUser && (
                            <button type="button" className="say-btn" title={t("anotherAnswer")} aria-label={t("anotherAnswer")} onClick={() => {
                              const next = { ...chosenVersion };
                              delete next[u];
                              setChosenVersion(next);
                              void api(`/api/conversations/${id}/regenerate`, { method: "POST" }).catch((err: Error) => setError(err.message));
                            }}>↻</button>
                          )}
                          {sources.get(e.seq) && (
                            <button type="button" className={`sources-btn small${sourcesFor === e.seq ? " on" : ""}`} aria-pressed={sourcesFor === e.seq} onClick={() => setSourcesFor(sourcesFor === e.seq ? null : e.seq)} title={getLocale() === "he" ? "האתרים שהתשובה התבססה עליהם" : "The sites this answer was based on"}>
                              🔗 {getLocale() === "he" ? "מקורות" : "Sources"} ({sources.get(e.seq)!.sources.length})
                            </button>
                          )}
                          {(() => {
                            const st2 = answerStats.get(e.seq);
                            if (!st2 || !st2.seconds) return null;
                            const secs = st2.seconds < 60 ? `${st2.seconds.toFixed(1)}s` : `${Math.floor(st2.seconds / 60)}m ${Math.round(st2.seconds % 60)}s`;
                            return (
                              <span className="answer-stats muted small" dir="ltr" title={getLocale() === "he" ? `${st2.tokens} טוקנים נכתבו ב-${secs}, כולל קריאת השאלה והכלים` : `${st2.tokens} tokens written in ${secs}, including reading the question and tools`}>
                                {st2.tps ? `${st2.tps.toFixed(1)} tok/s · ` : ""}{st2.wait ? `${getLocale() === "he" ? "קריאה" : "reading"} ${st2.wait.toFixed(1)}s · ` : ""}{secs}
                              </span>
                            );
                          })()}
                          {(() => {
                            // The token line: model · ↑in ↓out · cache % · context % · saved (a phone shows cache, context and saved only).
                            const tk = tokensByAnswer.get(e.seq);
                            if (!tk) return null;
                            const he = getLocale() === "he";
                            const pct = cachePercent(tk.cached, tk.cacheBase);
                            const est = tk.estimated ? "~" : "";
                            const saved = (tk.cached ?? 0) + (tk.pruned ?? 0);
                            return (
                              <span className={`answer-tokens small${pct === undefined && !tk.cached && !tk.pruned && !tk.images && tk.context === undefined ? " no-cache" : ""}`} dir="ltr" title={he ? `${tk.input} טוקנים נקראו, ${tk.output} נכתבו${tk.cached !== undefined ? `, ${tk.cached} מהם מהמטמון` : ""}${tk.cacheWrite ? `, ${tk.cacheWrite} נכתבו למטמון` : ""}${tk.pruned ? `, ${tk.pruned} לא נשלחו (תוצאות כלים ישנות כשורת סיכום, כלים מעבר לתקרה)` : ""}` : `${tk.input} tokens read, ${tk.output} written${tk.cached !== undefined ? `, ${tk.cached} of them from the cache` : ""}${tk.cacheWrite ? `, ${tk.cacheWrite} written to the cache` : ""}${tk.pruned ? `, ${tk.pruned} not sent (older tool results as a summary line, tools over the cap)` : ""}`}>
                                <span className="tk-chip tk-model">{shortModelName(tk.modelId)}</span>
                                <span className="tk-chip tk-io">↑{est}{kTokens(tk.input)} ↓{est}{kTokens(tk.output)}</span>
                                {pct !== undefined && <span className={`tk-chip tk-cache${pct >= 50 ? " good" : ""}`} dir={he ? "rtl" : "ltr"}>{he ? "מטמון" : "cache"} {pct}%</span>}
                                {tk.context !== undefined && <span className={`tk-chip tk-context${tk.context >= 85 ? " warn" : ""}`} dir={he ? "rtl" : "ltr"} title={tk.prefix ? (he ? `תחילת הבקשה הקבועה: ${kTokens(tk.prefix)} טוקנים` : `Stable start of the request: ${kTokens(tk.prefix)} tokens`) : undefined}>{he ? "הקשר" : "context"} {tk.context}%</span>}
                                {tk.images && <span className="tk-chip tk-images" dir={he ? "rtl" : "ltr"} title={he ? `תמונות שנשלחו למודל: עד ${tk.images.perStep} בשלב, ב-${tk.images.steps} שלבים` : `Pictures sent to the model: up to ${tk.images.perStep} per step, in ${tk.images.steps} step(s)`}>🖼 {tk.images.perStep}{he ? " לשלב" : "/step"}</span>}
                                {!!tk.pruned && <span className="tk-chip tk-pruned" dir={he ? "rtl" : "ltr"}>{he ? "קוצצו" : "pruned"} {kTokens(tk.pruned)}</span>}
                                {saved > 0 && <span className="tk-chip tk-saved" dir={he ? "rtl" : "ltr"}>{he ? "נחסכו" : "saved"} {kTokens(saved)}</span>}
                              </span>
                            );
                          })()}
                        </span>
                      );
                    })()}
                  </div>
                );
              case "approval_request":
                // Browser and computer actions: approval card v2 (site or app, target picture, why, 5-minute limit).
                return e.control ? <ControlApproval key={e.seq} convId={id} ev={e} pending={!!info?.pendingApprovals.includes(e.requestId)} result={approvalResults.get(e.requestId)} /> : <ApprovalCard key={e.seq} convId={id} ev={e} pending={!!info?.pendingApprovals.includes(e.requestId)} result={approvalResults.get(e.requestId)} />;
              case "plan":
                return (
                  <div key={e.seq} className="plan-card">
                    <div className="plan-head"><strong>{t("agentPlanTitle")}</strong></div>
                    <RichText text={e.text} />
                    {(info?.mode ?? conv.mode) === "plan" && !busy && (
                      <div className="row">
                        <button
                          type="button"
                          className="primary"
                          onClick={() =>
                            void (async () => {
                              await patch({ mode: "auto-edit" });
                              await api(`/api/conversations/${id}/messages`, { method: "POST", body: { text: t("planGo") } }).catch((err: Error) => setError(err.message));
                            })()
                          }
                        >
                          {t("planApprove")}
                        </button>
                        <span className="muted small">{t("planChangeHint")}</span>
                      </div>
                    )}
                  </div>
                );
              case "question":
                return <QuestionCard key={e.seq} convId={id} ev={e} pending={!!info?.pendingQuestions.includes(e.questionId)} answer={answers.get(e.questionId)} />;
              case "teammate":
                return (
                  <details key={e.seq} className={`teammate ${e.role}${e.approved === false ? " sent-back" : ""}`} open={e.role === "reviewer" && e.approved === false}>
                    <summary>
                      <span className="mate-role">{e.role === "planner" ? t("rolePlanner") : t("roleReviewer")}</span>
                      <span className="mate-model" dir="ltr">{e.modelId.split("/").pop()}</span>
                      {e.role === "reviewer" && <span className={`pill ${e.approved ? "good" : "bad"}`}>{e.approved ? t("reviewApproved") : t("reviewSentBack")}</span>}
                    </summary>
                    <div className="mate-body"><RichText text={e.text.replace(/^\s*\**APPROVED\**[:.]?\s*/i, "")} /></div>
                  </details>
                );
              case "note":
                return <p key={e.seq} className="muted note">{gateNoteText(e.text, L)}</p>;
              case "gate_ack": {
                const a = gate.acks.get(e.id);
                return a && ackShows(a, events, Object.keys(streaming).length > 0, gate.newestAck === a.firstSeq) ? <GateAckLine key={e.seq} ev={a.ev} /> : null;
              }
              case "gate_plan": {
                const v = gate.plans.get(e.planId);
                return v ? <GatePlanCard key={e.seq} view={v} convId={id} /> : null;
              }
              case "routed":
                // "Auto" picked the model for the reply below, and why (model-router.ts); with loadSec it is loading.
                return <p key={e.seq} className="muted note routed-line"><span aria-hidden="true">✨ </span><span dir="ltr">{routeName(e.modelId)}</span> — {routeWhy(e.why)}{e.loadSec ? ` · ${L(`טוען את המודל (כ-${e.loadSec} שניות)`, `loading the model (about ${e.loadSec} s)`)}` : ""}</p>;
              case "checkpoint":
                return (
                  <div key={e.seq} className="checkpoint-line">
                    <button
                      type="button"
                      className="link-btn small"
                      disabled={busy}
                      title={t("cpHint")}
                      onClick={() => {
                        if (!confirm(t("cpConfirm"))) return;
                        void api(`/api/conversations/${id}/checkpoints/${encodeURIComponent(e.id)}/restore`, { method: "POST" }).catch((err: Error) => setError(err.message));
                      }}
                    >
                      ↺ {t("cpRestore")}
                    </button>
                  </div>
                );
              case "compacted":
                return <p key={e.seq} className="muted note">{t("compactedNote")}</p>;
              case "access":
                return <p key={e.seq} className="muted note" dir="auto">{t("accessGiven")} <span className="mono" dir="ltr">{e.path}</span></p>;
              case "undo":
                return <p key={e.seq} className="muted note">{t("undone", { path: e.path })}</p>;
              case "receipt":
                return <RunReceipt key={e.seq} convId={id} ev={e} busy={busy} undoneFiles={undoneFiles.get(e.run)} />;
              case "undo_run":
                return <p key={e.seq} className="muted note">{L(`בוטלו השינויים של ריצה: ${e.files.length} קבצים הוחזרו.`, `A run's changes were undone: ${e.files.length} files put back.`)}</p>;
              case "status":
                if (e.status !== "error") return null;
                return (
                  <p key={e.seq} className="error row">
                    <span className="grow">{e.message}</span>
                    {!busy && e.seq === events.at(-1)?.seq && <button type="button" className="retry-btn" onClick={retry}><LineIcon name="refresh" size={15} />{L("נסה שוב", "Try again")}</button>}
                    {!busy && e.seq === events.at(-1)?.seq && <button type="button" className="retry-btn" onClick={() => void investigate()}><LineIcon name="microscope" size={15} />{L("חקור", "Investigate")}</button>}
                    {e.seq === events.at(-1)?.seq && <button type="button" className="retry-btn" onClick={() => setReportOpen(true)}><LineIcon name="chat" size={15} />{L("דווח", "Report")}</button>}
                  </p>
                );
              default:
                return null;
            }
          })}
          </ChatLiveContext.Provider>
          {Object.entries(streaming).map(([turn, text]) => (
            <div key={`s${turn}`} className="msg streaming">{translated[Number(turn)] ? <TranslatedText streaming text={translated[Number(turn)]!} original={text} render={(x) => <RichText text={x} />} /> : <RichText text={text} />}</div>
          ))}
          {/* What the turn does now (a tool, an approval, thinking) and how long it has run (turn-status.ts). */}
          {todo?.current && <TodoCard view={todo} busy={busy} />}
          {busy && <TurnStatusLine local={modelOptions.find((m) => m.id === conv.modelId)?.location === "local"} status={turnStatus(events, info ?? {}, Object.keys(streaming).length > 0)} todo={todoCount(todo)} />}
          {/* The run guard thinks the turn may be stuck (core chat-run-guard.ts): "Hint" fills the composer, "Stop" stops; nothing by itself. */}
          {busy && (() => {
            const reason = currentGuardAdvice(events);
            return reason ? (
              <RunGuardLine
                reason={reason}
                onStop={() => stopTurn()}
                onHint={(text) => {
                  setInput((v) => (v.trim() ? `${v.trimEnd()}\n${text}` : text));
                  requestAnimationFrame(() => (document.querySelector(".composer textarea") as HTMLTextAreaElement | null)?.focus());
                }}
              />
            ) : null;
          })()}
          {/* The local model is busy, out of memory or off and a free cloud helper is ready (core reroute-offer.ts): one tap answers this turn through the cloud. */}
          {(() => {
            const reason = openRerouteOffer(events);
            return reason ? (
              <RerouteLine
                reason={reason}
                {...(busy ? { onStop: () => stopTurn() } : {})}
                onReroute={() =>
                  api(`/api/conversations/${id}/reroute-free`, { method: "POST" })
                    .then(() => {
                      setResync((n) => n + 1);
                      return undefined;
                    })
                    .catch((e: Error) => e.message)
                }
              />
            ) : null;
          })()}
          {/* After the full game mode: "the models are back" (heavy-app.ts `back`), until closed. */}
          {!busy && <ModelsBackLine />}
          {/* When the turn ends, the live line collapses to "Done in 0:42 · 38 tok/s" (turn-status.ts). */}
          {!busy && events.at(-1)?.type === "assistant" && (() => {
            const summary = turnSummary(events);
            return summary ? <TurnDoneLine summary={summary} /> : null;
          })()}
          {busy && stalled && (
            <div className="card row resume-card" role="status">
              <span className="grow small">{L("נראה שהצ'אט נתקע — לא הגיע ממנו כלום כבר שתי דקות.", "This chat looks stuck: nothing has come from it for two minutes.")}</span>
              <button type="button" className="primary" onClick={retry}>{L("נסה שוב", "Try again")}</button>
              <button type="button" onClick={() => { lastWork.current = Date.now(); setStalled(false); }}>{L("לחכות עוד", "Keep waiting")}</button>
              <button type="button" onClick={() => void investigate(true)}><LineIcon name="microscope" size={15} />{L("עצור וחקור", "Stop and investigate")}</button>
            </div>
          )}
          {conv.archived && (
            <div className="card row archived-note" role="note">
              <span className="grow small">🗄 {L("הצ'אט הזה בארכיון: הוא לא מופיע ברשימות.", "This chat is archived: it is not in the lists.")}</span>
              <button type="button" onClick={() => void setArchived(id, false).then(() => setConv({ ...conv, archived: false }), (e: Error) => setError(e.message))}>{L("להחזיר", "Restore")}</button>
            </div>
          )}
          {conv.interruptedAt && !busy && (
            <div className="card row resume-card" role="status">
              <span className="grow small" dir="auto" style={{ minWidth: 0, overflowWrap: "anywhere" }}>{conv.interruptedWhy === "stuck"
                ? L("העבודה כאן נעצרה לבד כי לא הייתה התקדמות (מצב אוטונומי). אפשר להמשיך מאיפה שעצר — הוא יבדוק מה כבר נעשה וינסה דרך אחרת.", "The work here stopped by itself after no progress (autonomous mode). You can continue from where it stopped: it checks what was already done and tries another way.")
                : L("KesherAI נסגר (עדכון או הפעלה מחדש) באמצע העבודה כאן. אפשר להמשיך מאיפה שעצר — הוא יבדוק מה כבר נעשה ולא יחזור על זה.", "KesherAI closed (an update or a restart) while working here. You can continue from where it stopped: it checks what was already done and does not repeat it.")}</span>
              <button type="button" className="primary" onClick={() => resume(false)}>{L("המשך מאיפה שעצר", "Continue where it stopped")}</button>
              <button type="button" onClick={() => resume(true)}>{L("לא צריך", "Dismiss")}</button>
            </div>
          )}
          {/* Sub-agents the user started (the outside agent): no delegate call to sit under, so they come last. */}
          {helpers.runs.some((r) => !r.callId) && <div className="hcards">{helpers.runs.filter((r) => !r.callId).map((r) => <HelperCard key={r.id} run={r} convId={id} />)}</div>}
          {helpers.runs.some((r) => (r.swap?.phase === "loading" || r.swap?.phase === "back") && helperIsLive(r)) && <HelperSwapNotice runs={helpers.runs} convId={id} />}
          {error && <p className="error">{error}</p>}
          <div ref={bottom} style={{ scrollMarginBottom: "240px" }} />
          {farUp && (
            <button type="button" className="jump-down" aria-label={L("לסוף השיחה", "To the end of the chat")} onClick={() => { following.current = true; autoAtRef.current = Date.now(); bottom.current?.scrollIntoView({ block: "end", behavior: "smooth" }); setFarUp(false); }}>
              ↓{Object.keys(streaming).length ? <span className="jump-dot" aria-hidden /> : null}
            </button>
          )}
        </div>
        <form
          className={`composer ${dragging ? "dragging" : ""}`}
          onSubmit={(e) => { e.preventDefault(); void send(); }}
          onDragOver={(e) => { if (desktop()?.pathOf) { e.preventDefault(); setDragging(true); } }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            const bridge = desktop();
            if (!bridge?.pathOf) return;
            e.preventDefault();
            setDragging(false);
            const paths = [...e.dataTransfer.files].map((f) => bridge.pathOf!(f)).filter(Boolean);
            void attachments.attach(paths);
          }}
        >
          {helpers.runs.some(helperIsLive) && (
            <HelpersStrip
              runs={helpers.runs}
              convId={id}
              onOpen={(r) => {
                // A computer shows the card in the thread; the phone (or a run with no card) opens it as a sheet.
                // A plan's sub-agent opens its plan (its card, or the plan's sheet on the phone).
                const card = document.getElementById(r.plan ? `plan-${r.plan.id}` : `helper-${r.id}`);
                if (card && !matchMedia("(max-width: 760px)").matches) card.scrollIntoView({ block: "center", behavior: "smooth" });
                else setHelperSheet(r.plan ? `plan:${r.plan.id}` : r.id);
              }}
            />
          )}
          {helperSheet?.startsWith("plan:") && plans.find((v) => `plan:${v.plan.id}` === helperSheet) && <PlanSheet view={plans.find((v) => `plan:${v.plan.id}` === helperSheet)!} convId={id} onOpen={(r) => setHelperSheet(r.id)} onClose={() => setHelperSheet(null)} />}
          {helperSheet && helpers.runs.find((r) => r.id === helperSheet) && <HelperSheet run={helpers.runs.find((r) => r.id === helperSheet)!} convId={id} onClose={() => setHelperSheet(null)} />}
          {!conv.auto && <TrainWarnLine convId={id} modelId={conv.modelId} />}
          <div className="box">
            <PromptTextarea
              rows={2}
              value={input}
              placeholder={`${conv.kind === "code" ? t("codePlaceholder") : t("messagePlaceholder")}${helpers.agents.length ? L(" (@ לסוכן מסוים)", " (@ for a specific agent)") : ""}`}
              aria-label={t("messagePlaceholder")}
              onValue={setInput}
              commands={slashCommands}
              at={{ members: true, models: modelOptions.filter((m) => !m.id.startsWith("agent/")).map((m) => ({ id: m.id, name: shortModelName(m.name || m.id) })), onModel: (mid) => void patch({ modelId: mid }), agents: helpers.agents.map((a) => ({ name: a.name, ...(a.description ? { hint: a.description } : a.external ? { hint: L("Antigravity CLI בעותק נפרד, רק כשאתה מפעיל", "Antigravity CLI in its own copy, only when you start it") } : {}) })) }}
              onKeyDown={(e) => {
                // Enter sends (or queues while it answers); Alt+Enter steers the running turn at its next step.
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send(e.altKey);
                }
              }}
            />
            {/* A connector that is on but needs a sign-in: sign in here (the PC) or from the PC's browser (the phone). */}
            <ConnectorSignIn />
            {/* Messages typed while it works: chips to edit, send now or remove, and the Queue / Steer switch. */}
            <QueueChips convId={id} queued={info?.queued ?? []} {...(info?.queuePaused ? { paused: true } : {})} busy={busy} typing={!!input.trim()} mode={qMode} onMode={setQMode} {...(info?.canSteer === false ? { canSteer: false } : {})} asking={stopAsk && busy && stopAsks(info?.queued.length ?? 0, info?.queuePaused)} onStop={(after) => (after ? stopTurn(after) : setStopAsk(false))} />
            {pluginUi.composerActions.length > 0 && (
              <div className="composer-actions">
                {pluginUi.composerActions.map((a) => (
                  <button key={`${a.pluginId}/${a.id}`} type="button" className="chip-text" onClick={() => setInput(a.prompt)} title={a.prompt}>{a.label}</button>
                ))}
              </div>
            )}
            {unrealSetup && (
              <div className="row unreal-setup small">
                <span className="grow">🎮 {unrealSetup.msg ?? (getLocale() === "he" ? `לחבר את פרויקט ה-Unreal (UE ${unrealSetup.engine || "?"}) לצ'אט:` : `Connect the Unreal project (UE ${unrealSetup.engine || "?"}) to the chat:`)}</span>
                {!unrealSetup.msg && (/^5\.(8|9|\d\d)/.test(unrealSetup.engine) || !/^\d/.test(unrealSetup.engine)) && (
                  <button type="button" className="primary" onClick={() => void api<{ message: string }>("/api/unreal/mcp-setup", { method: "POST", body: { project: unrealSetup.path } }).then((r) => setUnrealSetup({ ...unrealSetup, msg: r.message }), (e: Error) => setError(e.message))}>{getLocale() === "he" ? "הפעל MCP של Unreal (5.8+)" : "Turn on Unreal's MCP (5.8+)"}</button>
                )}
                {!unrealSetup.msg && (
                  <button type="button" onClick={() => void api("/api/unreal/install", { method: "POST", body: { project: unrealSetup.path } }).then(() => setUnrealSetup({ ...unrealSetup, msg: getLocale() === "he" ? "מתקין את KesherAI Bridge (בונה פעם אחת לכל גרסת מנוע; ההתקדמות בעמוד Unreal)…" : "Installing KesherAI Bridge (built once per engine version; progress on the Unreal page)…" }), (e: Error) => setError(e.message))}>{getLocale() === "he" ? "התקן KesherAI Bridge" : "Install KesherAI Bridge"}</button>
                )}
                <button type="button" aria-label={getLocale() === "he" ? "סגור" : "Close"} onClick={() => setUnrealSetup(null)}>✕</button>
              </div>
            )}
            <ComposerBar
              attach={attachments.menu}
              onInsert={(txt) => setInput((v) => `${v}${v && !v.endsWith("\n") ? "\n" : ""}${txt}`)}
              web={web}
              onWeb={setWeb}
              {...(voicePart ? { onDictate: (txt: string) => setInput((v) => (v ? `${v.trimEnd()} ${txt}` : txt)) } : {})}
              {...(conv.kind === "chat" ? { persona: { value: conv.personaId, onChange: (p: { id: string } | null) => void patch({ personaId: p?.id ?? null }) } } : {})}
              model={{ models: modelOptions, value: conv.modelId, onChange: (mid) => void patch({ modelId: mid, ...(conv.auto ? { auto: false } : {}), ...(conv.gate ? { gate: false } : {}) }), ...(conv.kind === "chat" ? { auto: { on: !!conv.auto, onChange: (on: boolean) => void patch({ auto: on, ...(conv.gate ? { gate: false } : {}) }) }, gate: { on: !!conv.gate, onChange: (on: boolean) => void patch({ gate: on, ...(on && conv.auto ? { auto: false } : {}) }) } } : {}), thinking: { ...(conv.thinking ? { value: conv.thinking } : {}), onChange: (level) => void patch({ thinking: level }) }, ...(conv.kind === "chat" ? { debate: { ...(conv.debate ? { value: conv.debate } : {}), onChange: (v: "on" | "off" | null) => void patch({ debate: v }) }, runOn: { ...(conv.runOn ? { value: conv.runOn } : {}), onChange: (v: string | null) => void patch({ runOn: v }) } } : {}) }}
              mode={{ value: info?.mode ?? conv.mode, onChange: (m) => void patch({ mode: m }) }}
              modeInMenu={conv.kind !== "code"}
              extra={
                <>
                  {/* Web search's own settings (depth, sites) only while web search is on, or this chat changed them: one ⚙ less otherwise. */}
                  {(web || !!conv.web) && <WebPrefsChip value={conv.web} onChange={(w) => void patch({ web: w })} />}
                  {/* Unity's project chip: always in code sessions; in a plain chat once a project is chosen or the Editor is open
                      (a chat adds a project from the + menu). ComfyUI's state and queue in every chat. */}
                  <UnityChip onlyWhenInUse={conv.kind !== "code"} onUse={(txt) => setInput((v) => (v.trim() ? v : txt))} />
                  <ComfyChip />
                  {(() => {
                    // How full the model's context was at its last call (chat-status.ts); Compact is offered from 80%.
                    const share = contextShare(ctxUsed, info?.contextTokens);
                    return share !== undefined && info?.contextTokens ? <ContextRing share={share} used={ctxUsed} window={info.contextTokens} busy={busy} onCompact={() => void compactNow()} /> : null;
                  })()}
                  {/* A cloud server's prompt cache about to run out (or gone): chat/CacheChip.tsx. */}
                  <CacheChip events={events} busy={busy} />
                  {voicePart && (
                    <button type="button" className="chip voice-chip" title={t("voiceMode")} aria-label={t("voiceMode")} onClick={() => setVoice(true)}>
                      <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 6.5v3M5 4v8M8 2v12M11 4.5v7M14 6.5v3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
                    </button>
                  )}
                </>
              }
              send={
                busy ? (
                  <>
                    {input.trim() && <button type="submit" className="send queue-send" aria-label={t("queueSendHint")} title={t("queueSendHint")}>↑</button>}
                    {(() => {
                      // With messages waiting, Stop first asks what happens to them (QueueChips: send next or clear).
                      const asks = stopAsks(info?.queued.length ?? 0, info?.queuePaused);
                      const label = asks ? L("לעצור (ולבחור מה לעשות עם התור)", "Stop (and choose what to do with the queue)") : t("stop");
                      return (
                        <button
                          type="button"
                          className="send stop"
                          aria-expanded={asks ? stopAsk : undefined}
                          onClick={(ev) => {
                            if (asks) {
                              setStopAsk((v) => !v);
                              return;
                            }
                            // The Stop button goes away: keyboard and screen-reader focus goes back to the message box.
                            (ev.currentTarget.closest(".composer")?.querySelector("textarea") as HTMLTextAreaElement | null)?.focus();
                            stopTurn();
                          }}
                          aria-label={label}
                          title={label}
                        >
                          ■
                        </button>
                      );
                    })()}
                  </>
                ) : undefined
              }
              canSend={!!input.trim()}
            />
          </div>
        </form>
      </div>
      {/* The panes (Steps, Files, Context, Coach) open beside the chat, like the panes in Claude's sessions: one
          column whose width can be dragged; on a phone, a sheet over the lower part of the chat. Ctrl+\ closes it. */}
      {anyPane && (
        <aside className={`conv-panes${browserOpen && browserWide ? " expanded" : ""}`} style={{ width: paneWidth }} aria-label={getLocale() === "he" ? "חלוניות" : "Panes"}>
          <div className="conv-panes-grip" role="separator" aria-orientation="vertical" aria-label={getLocale() === "he" ? "שינוי רוחב החלוניות" : "Resize the panes"} onPointerDown={startPaneResize} />
          <div className="conv-panes-head">
            <span className="muted small grow">{getLocale() === "he" ? "חלוניות" : "Panes"}</span>
            {browserOpen && (
              <button type="button" className="icon-btn" aria-pressed={browserWide} title={browserWide ? (getLocale() === "he" ? "החזר את הדפדפן לרוחב הרגיל" : "Back to the normal browser width") : (getLocale() === "he" ? "הרחב את הדפדפן: רוב החלון, והשיחה צרה לידו" : "Expand the browser: most of the window, the chat narrow beside it")} aria-label={browserWide ? (getLocale() === "he" ? "החזר את הדפדפן לרוחב הרגיל" : "Back to the normal browser width") : (getLocale() === "he" ? "הרחב את הדפדפן" : "Expand the browser")} onClick={() => setBrowserWide(!browserWide)}>{browserWide ? "⤡" : "⤢"}</button>
            )}
            <button type="button" className="icon-btn" title={getLocale() === "he" ? "סגור את כל החלוניות (Ctrl+\\)" : "Close all panes (Ctrl+\\)"} aria-label={getLocale() === "he" ? "סגור את כל החלוניות" : "Close all panes"} onClick={closePanes}>✕</button>
          </div>
          <div className="conv-panes-body">
            {sourcesFor !== null && sources.get(sourcesFor) && <SourcesPanel data={sources.get(sourcesFor)!} onClose={() => setSourcesFor(null)} />}
            {browserOpen && <BrowserPanel />}
            {stepsOpen && <StepsPanel steps={taskSteps.steps} busy={busy} fallback={stepsFallback} onClose={() => setStepsOpen(false)} />}
            {filesOpen && <FilesPanel convId={id} refresh={toolResults} onCount={(n) => setFileCount(n)} />}
            {contextOpen && <ContextPanel convId={id} refresh={busy ? -1 : events.length} lastCall={lastMainCall} />}
            {coachOpen && <CoachPanel convId={id} refresh={events.length} onUsePrompt={(text) => setInput(text)} />}
          </div>
        </aside>
      )}
      {showIde && (
        <Suspense fallback={<aside className="workspace"><p className="muted ws-empty">{t("loading")}</p></aside>}>
          <Workspace convId={id} events={events} refresh={toolResults} onFixInChat={(txt) => setInput((v) => `${v}${v && !v.endsWith("\n") ? "\n" : ""}${txt}`)} />
        </Suspense>
      )}
      </div>
    </>
  );
}

/**
 * Tells a screen reader what the chat is doing, in one polite line that changes only when the state does:
 * writing an answer, waiting for the user's approval, or done. Empty at first, so the region exists before
 * its first message (docs/DESIGN_RESEARCH.md, accessibility).
 *
 * @param p.status - The conversation's status.
 * @param p.waiting - Whether an approval waits for the user.
 * @param p.stopAsked - When she pressed Stop (0: not in this run), so the end is said as "Stopped".
 */
function ChatStatus({ status, waiting, stopAsked = 0 }: { status: string | undefined; waiting: boolean; stopAsked?: number }) {
  const he = getLocale() === "he";
  const now = waiting || status === "waiting" ? "waiting" : status === "running" ? "running" : "idle";
  const [said, setSaid] = useState("");
  const before = useRef("idle");
  const runStart = useRef(0);
  const timer = useRef(0);
  useEffect(() => {
    if (before.current === now) return;
    const was = before.current;
    before.current = now;
    if (now === "running" && was === "idle") runStart.current = Date.now();
    const line = now === "running" ? (he ? "כותב תשובה" : "Writing an answer") : now === "waiting" ? (he ? "מחכה לאישור שלך" : "Waiting for your approval") : was === "running" || was === "waiting" ? (stopAsked >= runStart.current && stopAsked > 0 ? (he ? "נעצר" : "Stopped") : he ? "התשובה מוכנה" : "The answer is ready") : "";
    // NVDA missed the first line on a new chat: the region and its text came in the same moment. A short wait lets
    // the reader see the empty region first (NVDA pass, t50).
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setSaid(line), 400);
  }, [now, he, stopAsked]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{said}</div>;
}
