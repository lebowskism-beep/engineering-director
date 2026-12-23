import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import {
  emptySessionView,
  foldEvents,
  openInteractions,
  type Answer,
  type Interaction,
  type ReceivedEvent,
  type SessionView,
} from "eve/events";
import { createEngineeringDirectorMobileClient } from "../../src/mobile/eve-client";
import { NativeInteractionQueue } from "./NativeInteractionQueue";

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

type InteractionLifecycle = {
  responseToInteraction: Map<string, string>;
  awaitingSettlement: Set<string>;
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

function eventPosition(event: SessionStreamEvent): string {
  const meta = eventRecord(event).meta;
  if (typeof meta === "object" && meta !== null) {
    const position = (meta as Record<string, unknown>).position;
    if (typeof position === "object" && position !== null) {
      const value = position as Record<string, unknown>;
      if (typeof value.line === "number" && typeof value.index === "number") {
        return `${value.line}:${value.index}`;
      }
    }
  }
  return event.type;
}

function updateInteractionLifecycle(
  event: ReceivedEvent,
  lifecycle: InteractionLifecycle,
): void {
  const data = typeof event.data === "object" && event.data !== null
    ? event.data as Record<string, unknown>
    : {};
  if (event.type === "response.submitted") {
    if (typeof data.responseId === "string" && typeof data.interactionId === "string") {
      lifecycle.responseToInteraction.set(data.responseId, data.interactionId);
      lifecycle.awaitingSettlement.add(data.interactionId);
    }
    return;
  }
  if (event.type === "response.settled") {
    if (typeof data.responseId !== "string") return;
    const interactionId = lifecycle.responseToInteraction.get(data.responseId);
    lifecycle.responseToInteraction.delete(data.responseId);
    if (interactionId && data.outcome !== "applied") {
      lifecycle.awaitingSettlement.delete(interactionId);
    }
    return;
  }
  if (event.type === "interaction.settled" && typeof data.interactionId === "string") {
    lifecycle.awaitingSettlement.delete(data.interactionId);
  }
}

function projectPendingInteractions(view: SessionView): Interaction[] {
  return openInteractions(view).filter((item) => item.request.kind !== "sign-in");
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
    case "interaction.opened": {
      const request = typeof data.request === "object" && data.request !== null
        ? data.request as Record<string, unknown>
        : {};
      return request.kind === "sign-in"
        ? "The agent needs you to sign in. Complete this connection in the web client."
        : "The agent needs your approval or input.";
    }
    case "interaction.settled":
      return typeof data.outcome === "string"
        ? `Your response was recorded: ${data.outcome}.`
        : "The agent request was settled.";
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
  return [...lines, { id: `activity:${eventPosition(event)}`, role: "activity", text: activity }];
}

export function AgentWorkspace(props: Props) {
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("Your conversation is stored by the agent service.");
  const [error, setError] = useState<string | null>(null);
  const [interactions, setInteractions] = useState<Interaction[]>([]);
  const [submittingInteractionId, setSubmittingInteractionId] = useState<string | null>(null);
  const [awaitingSettlementIds, setAwaitingSettlementIds] = useState<string[]>([]);
  const viewRef = useRef<SessionView>(emptySessionView());
  const lifecycleRef = useRef<InteractionLifecycle>({
    responseToInteraction: new Map(),
    awaitingSettlement: new Set(),
  });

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
        const received = snapshot.events as unknown as ReceivedEvent[];
        viewRef.current = foldEvents(emptySessionView(), received);
        lifecycleRef.current = {
          responseToInteraction: new Map(),
          awaitingSettlement: new Set(),
        };
        for (const event of received) {
          updateInteractionLifecycle(event, lifecycleRef.current);
        }
        setAwaitingSettlementIds([...lifecycleRef.current.awaitingSettlement]);
        setInteractions(projectPendingInteractions(viewRef.current));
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
    response: { stream(): AsyncIterable<SessionStreamEvent> },
  ) => {
    for await (const event of response.stream()) {
      const received = event as unknown as ReceivedEvent;
      viewRef.current = foldEvents(viewRef.current, [received]);
      updateInteractionLifecycle(received, lifecycleRef.current);
      setAwaitingSettlementIds([...lifecycleRef.current.awaitingSettlement]);
      setInteractions(projectPendingInteractions(viewRef.current));
      setLines((current) => applyEvent(current, event));
      if (event.type === "turn.settled") setStatus("Ready for your next instruction.");
      if (event.type === "interaction.opened") {
        const request = dataRecord(event).request;
        const kind = typeof request === "object" && request !== null
          ? (request as Record<string, unknown>).kind
          : undefined;
        setStatus(kind === "sign-in"
          ? "Sign-in required. Complete this connection in the web client."
          : "Waiting for your decision.");
      }
      if (event.type === "response.submitted") {
        setStatus("Response sent. Waiting for the agent service to confirm it.");
      }
      if (event.type === "interaction.settled") {
        const outcome = dataRecord(event).outcome;
        setStatus(typeof outcome === "string"
          ? `Agent request settled: ${outcome}.`
          : "Agent request settled.");
      }
    }
  }, []);

  const send = useCallback(async () => {
    const message = draft.trim();
    if (!message || busy || submittingInteractionId !== null) return;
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
      let response;
      if (sessionId) {
        session = client.sessions.attach(sessionId);
        response = await session.send(message);
      } else {
        const created = await client.sessions.create({ message });
        session = created.session;
        response = created.delivery;
        viewRef.current = emptySessionView();
        lifecycleRef.current = {
          responseToInteraction: new Map(),
          awaitingSettlement: new Set(),
        };
        setInteractions([]);
        setAwaitingSettlementIds([]);
        setSessionId(session.id);
        await props.storage.setItemAsync(SESSION_STORAGE_KEY, session.id);
      }
      setStatus("Agent is working…");
      await consume(response);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The agent request failed.");
      setStatus("Connection interrupted. Your server-side session may still be running.");
    } finally {
      setBusy(false);
    }
  }, [busy, client, consume, draft, props.storage, sessionId, submittingInteractionId]);

  const answerInteraction = useCallback(async (answer: Answer) => {
    if (!sessionId || submittingInteractionId !== null || busy) return;
    setSubmittingInteractionId(answer.interactionId);
    setError(null);
    setStatus("Sending your response…");
    try {
      const session = client.sessions.attach(sessionId);
      const delivery = await session.respond([answer]);
      setStatus("Response submitted. Waiting for authoritative confirmation…");
      await consume(delivery);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Your response could not be submitted.");
      setStatus("The request remains pending unless the agent service confirms otherwise.");
    } finally {
      setSubmittingInteractionId(null);
    }
  }, [busy, client, consume, sessionId, submittingInteractionId]);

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
    if (busy || submittingInteractionId !== null) return;
    try {
      await props.storage.deleteItemAsync(SESSION_STORAGE_KEY);
      viewRef.current = emptySessionView();
      lifecycleRef.current = {
        responseToInteraction: new Map(),
        awaitingSettlement: new Set(),
      };
      setAwaitingSettlementIds([]);
      setInteractions([]);
      setSessionId(null);
      setLines([]);
      setError(null);
      setStatus("New conversation ready. The previous server-side session remains available.");
    } catch {
      setError("Could not clear the saved session pointer.");
    }
  }, [busy, props.storage, submittingInteractionId]);

  return (
    <View style={styles.panel}>
      <View style={styles.header}>
        <View style={styles.headingCopy}>
          <Text style={styles.title}>Agent workspace</Text>
          <Text style={styles.caption}>Authenticated to the selected workspace</Text>
        </View>
        <Pressable accessibilityRole="button" disabled={busy || submittingInteractionId !== null} onPress={() => void newSession()} style={styles.smallButton}>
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

      <NativeInteractionQueue
        interactions={interactions}
        awaitingSettlementIds={awaitingSettlementIds}
        submittingInteractionId={submittingInteractionId}
        onAnswer={answerInteraction}
      />
      <Text style={styles.status}>{busy ? "● " : ""}{status}</Text>
      {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
      <TextInput
        accessibilityLabel="Message the engineering agent"
        editable={!busy && submittingInteractionId === null}
        multiline
        placeholder="Tell the agent what to do…"
        placeholderTextColor="#78879B"
        value={draft}
        onChangeText={setDraft}
        style={styles.input}
      />
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" disabled={busy || submittingInteractionId !== null || !draft.trim()} onPress={() => void send()} style={[styles.sendButton, (busy || submittingInteractionId !== null || !draft.trim()) && styles.disabled]}>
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
