import React, { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { loadConnection, saveConnection, type ConnectionConfig } from "./src/config";
import { listApprovals, answerApproval, streamDiffs, type Approval } from "./src/api";

/**
 * KesherAI mobile shell: push approvals, live diffs, file upload and whisper dictation.
 * Screens live in src/; this file is the tab container.
 */
const TABS = ["approvals", "diffs", "upload", "dictate"] as const;
type Tab = (typeof TABS)[number];

const TAB_LABEL: Record<Tab, string> = {
  approvals: "Approvals",
  diffs: "Diffs",
  upload: "Upload",
  dictate: "Dictate",
};

export default function App(): React.JSX.Element {
  const [tab, setTab] = useState<Tab>("approvals");
  const [cfg, setCfg] = useState<ConnectionConfig | null>(null);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [diff, setDiff] = useState("");

  useEffect(() => setCfg(loadConnection()), []);
  useEffect(() => {
    if (tab !== "approvals") return;
    void listApprovals().then(setApprovals);
  }, [tab]);
  useEffect(() => {
    if (tab !== "diffs") return;
    const ac = new AbortController();
    void streamDiffs((c) => setDiff((d) => d + c), ac.signal);
    return () => ac.stop();
  }, [tab]);

  const answer = (id: string, approved: boolean) => {
    void answerApproval(id, approved);
    setApprovals((a) => a.filter((x) => x.id !== id));
  };

  return (
    <View style={styles.root}>
      <Text style={styles.head}>{cfg ? `Connected: ${cfg.base}` : "Not paired — open Settings → Phone on desktop"}</Text>
      <ScrollView style={styles.body}>
        {tab === "approvals" && approvals.map((a) => (
          <View key={a.id} style={styles.card}>
            <Text style={styles.title}>{a.title}</Text>
            <Text>{a.detail}</Text>
            <View style={styles.row}>
              <Text onPress={() => answer(a.id, true)} style={styles.approve}>Approve</Text>
              <Text onPress={() => answer(a.id, false)} style={styles.deny}>Deny</Text>
            </View>
          </View>
        ))}
        {tab === "diffs" && <Text style={styles.diff}>{diff || "Waiting for diff stream…"}</Text>}
        {tab === "upload" && <Text>File/photo upload — pick a file and send to the desktop workspace.</Text>}
        {tab === "dictate" && <Text>Whisper.cpp dictation — record and transcribe on device.</Text>}
      </ScrollView>
      <View style={styles.tabs}>
        {TABS.map((t) => (
          <Text key={t} style={[styles.tab, t === tab && styles.tabOn]} onPress={() => setTab(t)}>
            {TAB_LABEL[t]}
          </Text>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingTop: 48 },
  head: { padding: 12, fontSize: 12, color: "#666" },
  body: { flex: 1, paddingHorizontal: 12 },
  card: { padding: 12, borderWidth: 1, borderColor: "#ddd", borderRadius: 12, marginBottom: 8 },
  title: { fontWeight: "600", marginBottom: 4 },
  row: { flexDirection: "row", gap: 16, marginTop: 8 },
  approve: { color: "#0a7", fontWeight: "600" },
  deny: { color: "#c33", fontWeight: "600" },
  diff: { fontFamily: "monospace", fontSize: 12 },
  tabs: { flexDirection: "row", justifyContent: "space-around", paddingVertical: 10, borderTopWidth: 1, borderColor: "#ddd" },
  tab: { color: "#888" },
  tabOn: { color: "#0a7", fontWeight: "700" },
});
