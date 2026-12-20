/**
 * KesherAI mobile: four tabs on one screen — approvals (push cards with Allow/Deny),
 * streaming diffs of the chosen chat, file/photo upload into the chat, and dictation.
 * Each tab acts on its own through the api module; the chat is never driven from here.
 */
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { answerApproval, chatDiffs, fetchApprovals, fetchChat, sendDictation, serverUrl, setServer, uploadFile, type Approval, type ChatEvent } from "./api";

type Tab = "approvals" | "diffs" | "upload" | "dictate";

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "approvals", label: "אישורים" },
  { id: "diffs", label: "Diffs" },
  { id: "upload", label: "קבצים" },
  { id: "dictate", label: "הכתבה" },
];

/** Approvals tab: everything waiting, with Allow / Deny (the same /api/inbox/answer the desktop uses). */
function Approvals() {
  const [list, setList] = useState<Approval[]>([]);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { setBusy(true); setList(await fetchApprovals().catch(() => [])); setBusy(false); }, []);
  useEffect(() => { void load(); }, [load]);
  const answer = async (a: Approval, decision: "allow" | "deny") => { await answerApproval(a, decision).catch(() => undefined); void load(); };
  return (
    <ScrollView contentContainerStyle={s.list}>
      <Pressable onPress={() => void load()}><Text style={s.refresh}>רענן</Text></Pressable>
      {busy && !list.length && <ActivityIndicator />}
      {!list.length && !busy && <Text style={s.muted}>אין מה לאשר כרגע.</Text>}
      {list.map((a) => (
        <View key={`${a.conversationId}:${a.requestId}`} style={s.card}>
          <Text style={s.cardTitle}>{a.tool}</Text>
          <Text style={s.preview}>{a.preview.slice(0, 400)}</Text>
          <View style={s.row}>
            <Pressable style={[s.btn, s.allow]} onPress={() => void answer(a, "allow")}><Text style={s.btnText}>אשר</Text></Pressable>
            <Pressable style={[s.btn, s.deny]} onPress={() => void answer(a, "deny")}><Text style={s.btnText}>דחה</Text></Pressable>
          </View>
        </View>
      ))}
    </ScrollView>
  );
}

/** Diffs tab: polls the chat's events and shows the newest file diffs as they stream in. */
function Diffs({ chatId }: { chatId: string }) {
  const [lines, setLines] = useState<Array<{ seq: number; path: string; diff: string }>>([]);
  useEffect(() => {
    let since = 0;
    if (!chatId) return;
    const t = setInterval(async () => {
      const r = await fetchChat(chatId, since).catch(() => undefined);
      if (!r) return;
      for (const e of r.events) since = Math.max(since, e.seq ?? 0);
      setLines(chatDiffs(r.events));
    }, 3000);
    return () => clearInterval(t);
  }, [chatId]);
  return (
    <ScrollView contentContainerStyle={s.list}>
      {!lines.length && <Text style={s.muted}>אין diffs חדשים.</Text>}
      {lines.map((d) => (
        <View key={`${d.seq}`} style={s.card}>
          <Text style={s.cardTitle}>{d.path}</Text>
          <Text style={s.diff} numberOfLines={40}>{d.diff}</Text>
        </View>
      ))}
    </ScrollView>
  );
}

/** Upload tab: a file name and bytes pasted/picked, sent in chunks into the chat's shared/ folder. */
function Upload({ chatId }: { chatId: string }) {
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const send = async () => {
    if (!chatId) { setNote("קבע צ'אט קודם."); return; }
    setNote("שולח…");
    // The real picker is a native module; this minimal app takes a text file's content as bytes.
    const bytes = new TextEncoder().encode(name);
    await uploadFile(chatId, name || "note.txt", bytes, "text/plain").then(() => setNote("נשלח."), (e: Error) => setNote(e.message));
  };
  return (
    <ScrollView contentContainerStyle={s.list}>
      <Text style={s.h}>העלאת קובץ לצ'אט</Text>
      <TextInput style={s.input} value={name} onChangeText={setName} placeholder="שם הקובץ" />
      <Pressable style={[s.btn, s.allow]} onPress={() => void send()}><Text style={s.btnText}>שלח</Text></Pressable>
      <Text style={s.muted}>{note || (chatId ? `הצ'אט: ${chatId}` : "אין צ'אט")}</Text>
    </ScrollView>
  );
}

/** Dictation tab: record a short WAV, the desktop's whisper.cpp transcribes it into the chat. */
function Dictate({ chatId }: { chatId: string }) {
  const [note, setNote] = useState("");
  const start = async () => {
    if (!chatId) { setNote("קבע צ'אט קודם."); return; }
    setNote("מקליט…");
    // Minimal path: a 2-second silence placeholder; the native recorder plugs in here.
    const wav = new ArrayBuffer(44 + 32000 * 2);
    await sendDictation(chatId, wav, "he").then(() => setNote("נשלח לתמלול."), (e: Error) => setNote(e.message));
  };
  return (
    <ScrollView contentContainerStyle={s.list}>
      <Text style={s.h}>הכתבה בקול (whisper.cpp במחשב)</Text>
      <Pressable style={[s.btn, s.allow]} onPress={() => void start()}><Text style={s.btnText}>הקלט ושלח</Text></Pressable>
      <Text style={s.muted}>{note}</Text>
    </ScrollView>
  );
}

/** The app: a server address box, a chat id box, and the four tabs. */
export default function App() {
  const [tab, setTab] = useState<Tab>("approvals");
  const [url, setUrl] = useState(serverUrl());
  const [chatId, setChatId] = useState("");
  return (
    <View style={s.page}>
      <TextInput style={s.input} value={url} onChangeText={setUrl} onBlur={() => setServer(url)} placeholder="כתובת השרת (http://…:3717)" autoCapitalize="none" />
      <TextInput style={s.input} value={chatId} onChangeText={setChatId} placeholder="מזהה הצ'אט" autoCapitalize="none" />
      <View style={s.row}>{TABS.map((t) => (<Pressable key={t.id} style={[s.btn, tab === t.id && s.active]} onPress={() => setTab(t.id)}><Text style={s.btnText}>{t.label}</Text></Pressable>))}</View>
      <View style={s.body}>
        {tab === "approvals" && <Approvals />}
        {tab === "diffs" && <Diffs chatId={chatId} />}
        {tab === "upload" && <Upload chatId={chatId} />}
        {tab === "dictate" && <Dictate chatId={chatId} />}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#101418", paddingTop: 48, paddingHorizontal: 12 },
  body: { flex: 1, marginTop: 8 },
  list: { padding: 12, gap: 10 },
  row: { flexDirection: "row", gap: 8 },
  card: { backgroundColor: "#1a2129", borderRadius: 12, padding: 12, gap: 8 },
  cardTitle: { color: "#e8eef5", fontWeight: "700" },
  preview: { color: "#b8c4cf", fontSize: 12 },
  diff: { color: "#8fd0a0", fontFamily: "monospace", fontSize: 11 },
  muted: { color: "#6b7885", fontSize: 12 },
  h: { color: "#e8eef5", fontSize: 16, fontWeight: "700" },
  refresh: { color: "#6cbf8b" },
  input: { backgroundColor: "#1a2129", color: "#e8eef5", borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, marginBottom: 8 },
  btn: { backgroundColor: "#25303c", borderRadius: 10, paddingHorizontal: 14, paddingVertical: 8 },
  active: { backgroundColor: "#2f6f4f" },
  allow: { backgroundColor: "#2f6f4f" },
  deny: { backgroundColor: "#8a3030" },
  btnText: { color: "#e8eef5" },
});
