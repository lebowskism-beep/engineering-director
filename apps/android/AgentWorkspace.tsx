import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type { SessionStreamEvent } from "eve/client";
import { createEngineeringDirectorMobileClient } from "../../src/mobile/eve-client";

const SESSION_STORAGE_KEY = "engineering-director.android.active-session.v1";

type ChatLine = {
  id: string;
  role: "user" | "assistant" | "activity";
  text: string;
};

type Props = {
  baseUrl: string;
  getAccessToken: () => Promise<string | null>;
  tenantId: string;
  workspaceId: string;
  fetch: typeof globalThis.fetch;
  storage: {
    getItemAsync(key: string): Promise<string | null>;
    setItemAsync(key: string, value: string): Promise<void>;
    deleteItemAsync(key: string): Promise<void>;
  };
};

function eventRecord(event: SessionStreamEvent): Record<string, unknown> {
  return event as unknown as Record<string, unknown>;
}

function dataRecord(event: SessionStreamEvent): Record<string, unknown> {
  const value = eventRecord(event).data;
  return typeof value === "object" && value !== null
    ? value as Record<string, unknown>
    : {};
}

function activityFor(event: SessionStreamEvent): string | null {
  const data = dataRecord(event);
  switch (event.type) {
    case "call.requested":
      return typeof data.name === "string" ? `Requested tool: ${data.name}` : "Agent requested a tool.";
    case "call.started":
      return typeof data.name === "string" ? `Running tool: ${data.name}` : "Running a tool.";
    case "call.settled":
      return "Tool finished.";
    case "task.started":
      return "Agent task started.";
    case "interaction.opened":
      return "The agent needs your approval or input. Approval controls are not yet available in this mobile preview.";
    case "turn.settled":
      return "Turn finished.";
    case "session.ended":
      return "Session ended.";
    default:
      return null;
  }
}

function applyEvent(lines: ChatLine[], event: SessionStreamEvent): ChatLine[] {
  const data = dataRecord(event);
  if (event.type === "content.delta" && typeof data.delta === "string") {
    const partId = typeof data.partId === "string" ? data.partId : "reply";
    const id = `assistant:${partId}`;
    const existing = lines.find((line) => line.id === id);
    if (existing) {
      return lines.map((line) => line.id === id ? { ...line, text: line.text + data.delta as string } : line);
    }
    return [...lines, { id, role: "assistant", text: data.delta }];
  }

  if (event.type === "content.completed" && data.phase === "reply" && typeof data.value === "string") {
    const partId = typeof data.partId === "string" ? data.partId : "reply";
    const id = `assistant:${partId}`;
    const existing = lines.some((line) => line.id === id);
    if (existing) {
      return lines.map((line) => line.id === id ? { ...line, text: data.value as string } : line);
    }
    return [...lines, { id, role: "assistant", text: data.value }];
  }

  const activity = activityFor(event);
  if (!activity) return lines;
  return [...lines, { id: `activity:${event.meta.position}`, role: "activity", text: activity }];
}

export function AgentWorkspace(props: Props) {
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("Your conversation is stored by the agent service.");
  const [error, setError] = useState<string | null>(null);

  const client = useMemo(() => createEngineeringDirectorMobileClient({
    baseUrl: props.baseUrl,
    getAccessToken: props.getAccessToken,
    getScope: async () => ({
      tenantId: props.tenantId,
      workspaceId: props.workspaceId,
    }),
    fetch: props.fetch,
  }), [props.baseUrl, props.getAccessToken, props.tenantId, props.workspaceId, props.fetch]);

  useEffect(() => {
    let active = true;
    async function restore() {
      try {
        const savedId = await props.storage.getItemAsync(SESSION_STORAGE_KEY);
        if (!active || !savedId) return;
        const session = client.sessions.attach(savedId);
        const snapshot = await session.snapshot();
        if (!active) return;
        setSessionId(savedId);
        setLines(snapshot.events.reduce(applyEvent, [] as ChatLine[]));
        setStatus("Restored your saved agent session.");
      } catch {
        if (active) {
          setError("The saved conversation could not be restored. Your server-side session has not been deleted.");
        }
      }
    }
    void restore();
    return () => { active = false; };
  }, [client, props.storage]);

  const consume = useCallback(async (
    delivery: { stream(): AsyncIterable<SessionStreamEvent> },
  ) => {
    for await (const event of delivery.stream()) {
      setLines((current) => applyEvent(current, event));
      if (event.type === "turn.settled") setStatus("Ready for your next instruction.");
      if (event.type === "interaction.opened") {
        setStatus("Waiting for a human decision. Use the web client to review this request until mobile approvals are implemented.");
      }
    }
  }, []);

  const send = useCallback(async () => {
    const message = draft.trim();
    if (!message || busy) return;
    setBusy(true);
    setError(null);
    setDraft("");
    setLines((current) => [...current, {
      id: `user:${Date.now()}`,
      role: "user",
      text: message,
    }]);
    setStatus("Sending to the agent…");
    try {
      let session;
      let delivery;
      if (sessionId) {
        session = client.sessions.attach(sessionId);
        delivery = await session.send(message);
      } else {
        const created = await client.sessions.create({ message });
        session = created.session;
        delivery = created.delivery;
        setSessionId(session.sessionId);
        await props.storage.setItemAsync(SESSION_STORAGE_KEY, session.sessionId);
      }
      setStatus("Agent is working…");
      await consume(delivery);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The agent request failed.");
      setStatus("Connection interrupted. Your server-side session may still be running.");
    } finally {
      setBusy(false);
    }
  }, [busy, client, consume, draft, props.storage, sessionId]);

  const cancel = useCallback(async () => {
    if (!sessionId || !busy) return;
    try {
      const session = client.sessions.attach(sessionId);
      const cancellation = await session.cancel();
      await cancellation.result();
      setStatus("Cancellation requested. Waiting for the agent to settle.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Cancellation could not be requested.");
    }
  }, [busy, client, sessionId]);

  const newSession = useCallback(async () => {
    if (busy) return;
    try {
      await props.storage.deleteItemAsync(SESSION_STORAGE_KEY);
      setSessionId(null);
      setLines([]);
      setError(null);
      setStatus("New conversation ready. The previous server-side session remains available.");
    } catch {
      setError("Could not clear the saved session pointer.");
    }
  }, [busy, props.storage]);

  return (
    <View style={styles.panel}>
      <View style={styles.header}>
        <View style={styles.headingCopy}>
          <Text style={styles.title}>Agent workspace</Text>
          <Text style={styles.caption}>Authenticated to the selected workspace</Text>
        </View>
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => void newSession()} style={styles.smallButton}>
          <Text style={styles.smallButtonText}>New chat</Text>
        </Pressable>
      </View>

      <ScrollView style={styles.transcript} contentContainerStyle={styles.transcriptContent}>
        {lines.length === 0 ? (
          <Text style={styles.empty}>Describe what you want to build, inspect, or fix. The agent will work in the selected workspace.</Text>
        ) : lines.map((line) => (
          <View key={line.id} style={[
            styles.message,
            line.role === "user" ? styles.userMessage : null,
            line.role === "activity" ? styles.activityMessage : null,
          ]}>
            <Text style={styles.messageRole}>
              {line.role === "user" ? "YOU" : line.role === "activity" ? "ACTIVITY" : "ENGINEERING DIRECTOR"}
            </Text>
            <Text style={[styles.messageText, line.role === "activity" && styles.activityText]}>{line.text}</Text>
          </View>
        ))}
      </ScrollView>

      <Text style={styles.status}>{busy ? "● " : ""}{status}</Text>
      {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
      <TextInput
        accessibilityLabel="Message the engineering agent"
        editable={!busy}
        multiline
        placeholder="Tell the agent what to do…"
        placeholderTextColor="#78879B"
        value={draft}
        onChangeText={setDraft}
        style={styles.input}
      />
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" disabled={busy || !draft.trim()} onPress={() => void send()} style={[styles.sendButton, (busy || !draft.trim()) && styles.disabled]}>
          <Text style={styles.sendText}>{busy ? "Working…" : "Send instruction"}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" disabled={!busy || !sessionId} onPress={() => void cancel()} style={[styles.cancelButton, (!busy || !sessionId) && styles.disabled]}>
          <Text style={styles.cancelText}>Stop</Text>
        </Pressable>
      </View>
      {busy ? <ActivityIndicator style={styles.spinner} color="#8FB9FF" /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { backgroundColor: "#192433", borderColor: "#2A3A50", borderWidth: 1, borderRadius: 18, padding: 16, marginBottom: 14 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 12 },
  headingCopy: { flex: 1 },
  title: { color: "#F4F7FC", fontSize: 18, fontWeight: "800" },
  caption: { color: "#94A3B8", fontSize: 11, marginTop: 4 },
  smallButton: { backgroundColor: "#253448", borderRadius: 9, paddingHorizontal: 12, paddingVertical: 9 },
  smallButtonText: { color: "#D8E5F8", fontSize: 11, fontWeight: "700" },
  transcript: { maxHeight: 420, minHeight: 130, borderTopWidth: 1, borderBottomWidth: 1, borderColor: "#2A3A50" },
  transcriptContent: { paddingVertical: 12, gap: 10 },
  empty: { color: "#94A3B8", fontSize: 13, lineHeight: 20, paddingVertical: 10 },
  message: { backgroundColor: "#202F41", borderRadius: 12, padding: 12 },
  userMessage: { backgroundColor: "#263B56" },
  activityMessage: { backgroundColor: "transparent", paddingVertical: 4, paddingHorizontal: 2 },
  messageRole: { color: "#8FB9FF", fontSize: 9, fontWeight: "900", letterSpacing: 1, marginBottom: 5 },
  messageText: { color: "#E5EDF8", fontSize: 13, lineHeight: 20 },
  activityText: { color: "#A0AEC0", fontSize: 11 },
  status: { color: "#94A3B8", fontSize: 11, marginTop: 10 },
  error: { color: "#F4A3A3", fontSize: 12, lineHeight: 18, marginTop: 8 },
  input: { color: "#F4F7FC", backgroundColor: "#101722", borderColor: "#35465C", borderWidth: 1, borderRadius: 12, minHeight: 86, maxHeight: 160, padding: 12, marginTop: 12, textAlignVertical: "top", fontSize: 14 },
  actions: { flexDirection: "row", gap: 8, marginTop: 10 },
  sendButton: { flex: 1, backgroundColor: "#8FB9FF", minHeight: 44, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  sendText: { color: "#101722", fontSize: 12, fontWeight: "900" },
  cancelButton: { backgroundColor: "#57343A", minWidth: 66, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  cancelText: { color: "#FFD7D7", fontSize: 12, fontWeight: "800" },
  disabled: { opacity: 0.45 },
  spinner: { marginTop: 12 },
});
