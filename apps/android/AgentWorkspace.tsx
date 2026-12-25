import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AppState,
  ActivityIndicator,
  Alert,
  Animated,
  Easing,
  FlatList,
  Image,
  Keyboard,
  Pressable,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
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
import { buildScreenshotEvidenceMessage } from "../../src/ai/screenshot-input";
import { DEFAULT_AGENT_MODEL, FREE_AGENT_MODELS, isFreeAgentModel, type FreeAgentModelId } from "../../src/ai/model-catalog";
import ImagePicker, { type PickedScreenshot } from "./modules/ed-image-picker";
import {
  applyInteractionLifecycleEvent,
  createInteractionLifecycle,
} from "../../src/mobile/interaction-lifecycle";
import { NativeInteractionQueue } from "./NativeInteractionQueue";
import { LiveVoiceControls } from "./LiveVoiceControls";
import { OfflineSpeechControls } from "./OfflineSpeechControls";
import { handleLiveVoiceTask } from "./voice-task-handler";
import type { LiveVoiceController } from "./LiveVoiceSession";
import { mobileSessionStorageKey, mobileVoiceTranscriptStorageKey } from "../../src/mobile/session-storage";
import { isLiveVoiceId, type LiveVoiceId } from "../../src/voice/voice-catalog";
import {
  appendLiveVoiceTaskContext,
  appendTranscriptFragment,
  formatLiveVoiceTaskContext,
  parseStoredVoiceTranscript,
  type LiveTranscriptDelta,
} from "../../src/mobile/live-voice-protocol";

const VOICE_STORAGE_KEY = "engineering-director.android.voice.v1";
// Voice is deferred from the lean release. It mounts only when explicitly enabled in a build.
const VOICE_FEATURES_ENABLED = process.env.EXPO_PUBLIC_ENABLE_VOICE === "true";

type ChatLine = {
  id: string;
  role: "user" | "assistant" | "activity";
  text: string;
};

type ScreenshotDraft = PickedScreenshot & { id: string };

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

const TERMINAL_TOKEN = /(\x1b\[[0-9;]*m|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\x60[^\x60]*\x60|\b(?:const|let|var|function|return|if|else|await|async|throw|new|class|export|import|from|true|false|null|undefined|SELECT|INSERT|UPDATE|DELETE|WHERE|JOIN|AND|OR)\b|\b\d+(?:\.\d+)?\b|(?:https?:\/\/|\/)[^\s]+|\b(?:ERROR|WARN|WARNING|INFO|DEBUG|SUCCESS|FAILED|PASS)\b)/gi;
function terminalColor(token: string): string {
  if (/^(ERROR|FAILED)$/i.test(token)) return "#FF5F6D";
  if (/^(WARN|WARNING)$/i.test(token)) return "#FFD75F";
  if (/^(SUCCESS|PASS)$/i.test(token)) return "#5FFF87";
  if (/^(INFO|DEBUG)$/i.test(token)) return "#5FD7FF";
  if (/^(const|let|var|function|return|if|else|await|async|throw|new|class|export|import|from|SELECT|INSERT|UPDATE|DELETE|WHERE|JOIN|AND|OR)$/i.test(token)) return "#D787FF";
  if (/^(true|false|null|undefined)$/i.test(token)) return "#FF87D7";
  if (/^["'\x60]/.test(token)) return "#A8FF60";
  if (/^\d/.test(token)) return "#FFAF5F";
  if (/^(https?:\/\/|\/)/.test(token)) return "#5FFFFF";
  return "";
}
function WorkingDots() {
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const animation = Animated.loop(
      Animated.timing(progress, {
        toValue: 3,
        duration: 1200,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    animation.start();
    return () => animation.stop();
  }, [progress]);

  return (
    <Text style={styles.workingDots}>
      { [0, 1, 2].map((index) => (
        <Animated.Text
          key={index}
          style={{
            color: "#5FFF87",
            opacity: progress.interpolate({
              inputRange: [index, index + 0.5, index + 1],
              outputRange: [0.12, 1, 0.12],
              extrapolate: "clamp",
            }),
          }}
        >.</Animated.Text>
      )) }
    </Text>
  );
}

function renderTerminalText(value: string, role: ChatLine["role"]) {
  const baseColor = role === "user" ? "#5FD7FF" : role === "activity" ? "#FFD75F" : "#E8F1FF";
  // Re-tokenizing a growing assistant response on every render is unbounded work.
  // Keep long output plain; short messages retain terminal syntax coloring.
  if (value.length > 2_048) return value;
  return value.split(TERMINAL_TOKEN).filter(Boolean).map((part, index) => (
    <Text key={index} style={{ color: terminalColor(part) || baseColor }}>{part}</Text>
  ));
}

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

function projectPendingInteractions(view: SessionView): Interaction[] {
  return openInteractions(view).filter((item) => item.request.kind !== "sign-in");
}

function eventIdentity(event: SessionStreamEvent): string | null {
  const meta = eventRecord(event).meta;
  if (typeof meta !== "object" || meta === null) return null;
  const position = (meta as Record<string, unknown>).position;
  if (typeof position !== "object" || position === null) return null;
  const value = position as Record<string, unknown>;
  if (typeof value.line !== "number" || typeof value.index !== "number") return null;
  return `${value.line}:${value.index}`;
}

function snapshotEventIdentities(events: readonly SessionStreamEvent[]): Set<string> {
  const identities = new Set<string>();
  for (const event of events) {
    const id = eventIdentity(event);
    if (id) identities.add(id);
  }
  return identities;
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

function applyEventBatch(lines: ChatLine[], events: readonly SessionStreamEvent[]): ChatLine[] {
  let result = lines;
  let pendingPartId: string | null = null;
  let pendingEvent: SessionStreamEvent | null = null;
  let pendingDelta = "";

  const flushDelta = () => {
    if (!pendingEvent) return;
    const combined = {
      ...pendingEvent,
      data: { ...dataRecord(pendingEvent), delta: pendingDelta },
    } as SessionStreamEvent;
    result = applyEvent(result, combined);
    pendingEvent = null;
    pendingPartId = null;
    pendingDelta = "";
  };

  for (const event of events) {
    const data = dataRecord(event);
    if (event.type === "content.delta" && data.phase === "reply" && typeof data.delta === "string") {
      const partId = typeof data.partId === "string" ? data.partId : "reply";
      if (pendingEvent && pendingPartId !== partId) flushDelta();
      pendingEvent ??= event;
      pendingPartId = partId;
      pendingDelta += data.delta;
      continue;
    }
    flushDelta();
    result = applyEvent(result, event);
  }
  flushDelta();
  return result;
}

function applyEvent(lines: ChatLine[], event: SessionStreamEvent): ChatLine[] {
  const data = dataRecord(event);
  if (event.type === "content.delta" && data.phase === "reply" && typeof data.delta === "string") {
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
  const activeSessionStorageKey = mobileSessionStorageKey(props.tenantId, props.workspaceId);
  const [draft, setDraft] = useState("");
  const [screenshots, setScreenshots] = useState<ScreenshotDraft[]>([]);
  const [voiceId, setVoiceId] = useState<LiveVoiceId>("marin");
  const [voiceTranscript, setVoiceTranscript] = useState<LiveTranscriptDelta[]>([]);
  const [voiceTranscriptScope, setVoiceTranscriptScope] = useState<string | null>(null);
  const [voiceTranscriptReady, setVoiceTranscriptReady] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("Your conversation is stored by the agent service.");
  const [modelId, setModelId] = useState<FreeAgentModelId>(DEFAULT_AGENT_MODEL);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelSaving, setModelSaving] = useState(false);
  const [quota, setQuota] = useState<{ available: boolean; used?: number; remaining?: number; limit?: number; resetAt?: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [interactions, setInteractions] = useState<Interaction[]>([]);
  const [submittingInteractionId, setSubmittingInteractionId] = useState<string | null>(null);
  const [awaitingSettlementIds, setAwaitingSettlementIds] = useState<string[]>([]);
  const viewRef = useRef<SessionView>(emptySessionView());
  const lifecycleRef = useRef(createInteractionLifecycle());
  const busyRef = useRef(false);
  const voiceControllerRef = useRef<LiveVoiceController | null>(null);
  const pendingVoiceControllerRef = useRef<LiveVoiceController | null>(null);
  const pendingVoiceDelegationRef = useRef<string | null>(null);
  const transcriptWriteQueueRef = useRef<Promise<void>>(Promise.resolve());
  const transcriptRef = useRef<FlatList<ChatLine> | null>(null);
  const followTranscriptRef = useRef(true);
  const seenEventIdsRef = useRef<Set<string>>(new Set());
  const foregroundSnapshotInFlightRef = useRef(false);

  useEffect(() => {
    let active = true;
    void props.storage.getItemAsync(VOICE_STORAGE_KEY).then((saved) => {
      if (active && isLiveVoiceId(saved)) setVoiceId(saved);
    }).catch(() => {
      // The default voice remains available if secure preference storage is unavailable.
    });
    return () => { active = false; };
  }, [props.storage]);

  const changeVoice = useCallback((nextVoice: LiveVoiceId) => {
    setVoiceId(nextVoice);
    void props.storage.setItemAsync(VOICE_STORAGE_KEY, nextVoice).catch(() => {
      setError("The voice preference could not be saved. It will reset to the default next time.");
    });
  }, [props.storage]);

  const handleVoiceTranscript = useCallback((fragment: LiveTranscriptDelta) => {
    setVoiceTranscript((current) => appendTranscriptFragment(current, fragment));
  }, []);

  const appendVoiceTaskContext = useCallback((content: string) => {
    setVoiceTranscript((current) => appendLiveVoiceTaskContext(current, content));
    const formatted = formatLiveVoiceTaskContext(content);
    if (formatted) voiceControllerRef.current?.sendSessionContext(formatted);
  }, []);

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
    let timer: ReturnType<typeof setInterval> | undefined;
    async function refreshQuota() {
      try {
        const token = await props.getAccessToken();
        if (!token) return;
        const response = await props.fetch(props.baseUrl.replace(/\/+$/, "") + "/api/openrouter/quota", {
          headers: { authorization: "Bearer " + token },
        });
        if (!response.ok) throw new Error("Quota unavailable");
        const payload = await response.json() as { available?: boolean; used?: number; remaining?: number; limit?: number; resetAt?: string | null };
        if (active) setQuota(payload.available === true ? { ...payload, available: true } : { available: false });
      } catch {
        if (active) setQuota({ available: false });
      }
    }
    void refreshQuota();
    timer = setInterval(() => void refreshQuota(), 60_000);
    return () => { active = false; if (timer) clearInterval(timer); };
  }, [props.baseUrl, props.getAccessToken, props.fetch]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const token = await props.getAccessToken();
        if (!token) return;
        const response = await props.fetch(`${props.baseUrl.replace(/\/+$/, "")}/api/preferences/model`, { headers: { authorization: `Bearer ${token}` } });
        if (!response.ok) return;
        const payload = await response.json() as { modelId?: unknown };
        if (active && isFreeAgentModel(payload.modelId)) setModelId(payload.modelId);
      } catch { /* Keep the safe free default when preference loading fails. */ }
    })();
    setSessionId(null);
    setLines([]);
    setInteractions([]);
    setAwaitingSettlementIds([]);
    setStatus("Restoring your saved agent session…");
    setError(null);
    viewRef.current = emptySessionView();
    lifecycleRef.current = createInteractionLifecycle();
    setVoiceTranscriptReady(false);
    setVoiceTranscriptScope(null);
    setVoiceTranscript([]);

    async function restore() {
      let savedId: string | null = null;
      try {
        savedId = await props.storage.getItemAsync(activeSessionStorageKey);
      } catch (caught) {
        // A storage read failure is not equivalent to an empty store. Do not silently
        // present a fresh conversation, which could cause the user to duplicate work.
        if (active) {
          setStatus("Unable to check your saved agent session.");
          setError(caught instanceof Error
            ? `Secure session storage could not be read: ${caught.message}`
            : "Secure session storage could not be read. Your server-side session has not been deleted.");
          setVoiceTranscriptReady(true);
        }
        return;
      }
      if (!active) return;

      const transcriptScope = savedId ?? "draft";
      try {
        const savedTranscript = await props.storage.getItemAsync(
          mobileVoiceTranscriptStorageKey(props.tenantId, props.workspaceId, transcriptScope),
        );
        if (!active) return;
        setVoiceTranscript(parseStoredVoiceTranscript(savedTranscript));
      } catch {
        if (active) setVoiceTranscript([]);
      }
      if (!active) return;
      setVoiceTranscriptScope(transcriptScope);

      if (!savedId) {
        setStatus("Ready for your next instruction.");
        setVoiceTranscriptReady(true);
        return;
      }

      try {
        const session = client.sessions.attach(savedId);
        const snapshot = await session.snapshot();
        if (!active) return;
        const snapshotEvents = snapshot.events as unknown as SessionStreamEvent[];
        seenEventIdsRef.current = snapshotEventIdentities(snapshotEvents);
        const received = snapshot.events as unknown as ReceivedEvent[];
        viewRef.current = foldEvents(emptySessionView(), received);
        lifecycleRef.current = createInteractionLifecycle(received);
        setAwaitingSettlementIds([...lifecycleRef.current.awaitingSettlement]);
        setInteractions(projectPendingInteractions(viewRef.current));
        setSessionId(savedId);
        setLines(applyEventBatch([], snapshotEvents));
        setStatus("Restored your saved agent session.");
      } catch {
        if (active) {
          setStatus("Ready to start a new conversation.");
          setError("The saved conversation could not be restored. Your server-side session has not been deleted.");
        }
      } finally {
        if (active) setVoiceTranscriptReady(true);
      }
    }
    void restore();
    return () => { active = false; };
  }, [activeSessionStorageKey, client, props.storage, props.tenantId, props.workspaceId, props.baseUrl, props.fetch, props.getAccessToken]);

  useEffect(() => {
    if (!sessionId) return;
    let active = true;
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active" || (!busyRef.current && submittingInteractionId === null) || foregroundSnapshotInFlightRef.current) return;
      foregroundSnapshotInFlightRef.current = true;
      void (async () => {
        try {
          const snapshot = await client.sessions.attach(sessionId).snapshot();
          if (!active) return;
          const snapshotEvents = snapshot.events as unknown as SessionStreamEvent[];
          seenEventIdsRef.current = snapshotEventIdentities(snapshotEvents);
          const received = snapshot.events as unknown as ReceivedEvent[];
          viewRef.current = foldEvents(emptySessionView(), received);
          lifecycleRef.current = createInteractionLifecycle(received);
          setAwaitingSettlementIds([...lifecycleRef.current.awaitingSettlement]);
          setInteractions(projectPendingInteractions(viewRef.current));
          setLines(applyEventBatch([], snapshotEvents));
          setStatus(busyRef.current
            ? "Conversation synchronized. The agent is still processing."
            : "Conversation synchronized.");
        } catch {
          if (active) setError("The conversation could not be refreshed after returning to the app.");
        } finally {
          foregroundSnapshotInFlightRef.current = false;
        }
      })();
    });
    return () => {
      active = false;
      subscription.remove();
      foregroundSnapshotInFlightRef.current = false;
    };
  }, [client, sessionId, submittingInteractionId]);

  useEffect(() => {
    if (!voiceTranscriptReady || !voiceTranscriptScope) return;
    const key = mobileVoiceTranscriptStorageKey(props.tenantId, props.workspaceId, voiceTranscriptScope);
    const serialized = JSON.stringify(voiceTranscript);
    transcriptWriteQueueRef.current = transcriptWriteQueueRef.current
      .catch(() => undefined)
      .then(() => props.storage.setItemAsync(key, serialized))
      .catch(() => {
        setError("The voice transcript could not be saved securely on this device.");
      });
  }, [props.storage, props.tenantId, props.workspaceId, voiceTranscript, voiceTranscriptReady, voiceTranscriptScope]);

  const updateModelPreference = useCallback(async (value: FreeAgentModelId) => {
    if (!isFreeAgentModel(value) || modelSaving) return;
    const previous = modelId;
    setModelId(value);
    setModelSaving(true);
    setModelMenuOpen(false);
    try {
      const token = await props.getAccessToken();
      if (!token) throw new Error("Your sign-in has expired. Sign in again.");
      const response = await props.fetch(`${props.baseUrl.replace(/\/+$/, "")}/api/preferences/model`, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ modelId: value }) });
      const payload = await response.json().catch(() => ({})) as { modelId?: string; error?: string };
      if (!response.ok || !isFreeAgentModel(payload.modelId)) throw new Error(payload.error ?? "Model preference could not be saved.");
      setModelId(payload.modelId);
    } catch (caught) {
      setModelId(previous);
      setError(caught instanceof Error ? caught.message : "Model preference could not be saved.");
    } finally { setModelSaving(false); }
  }, [modelId, modelSaving, props.baseUrl, props.fetch, props.getAccessToken]);

  const handleTranscriptScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const distanceFromBottom = contentSize.height - (contentOffset.y + layoutMeasurement.height);
    followTranscriptRef.current = distanceFromBottom <= 96;
  }, []);

  const followTranscript = useCallback(() => {
    if (!followTranscriptRef.current) return;
    // Wait for FlatList to commit the new content and calculate its final
    // viewport before scrolling. This also covers restored snapshots whose
    // rows arrive after the first layout pass.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (followTranscriptRef.current) {
          transcriptRef.current?.scrollToEnd({ animated: false });
        }
      });
    });
  }, []);

  useEffect(() => {
    // Keyboard resizing changes the transcript viewport without changing its
    // data. Re-apply bottom-follow after Android finishes the resize.
    const show = Keyboard.addListener("keyboardDidShow", followTranscript);
    const hide = Keyboard.addListener("keyboardDidHide", followTranscript);
    return () => {
      show.remove();
      hide.remove();
    };
  }, [followTranscript]);

  useEffect(() => {
    followTranscript();
  }, [lines, followTranscript]);

  const consume = useCallback(async (
    response: { deliveryId: string; stream(): AsyncIterable<SessionStreamEvent> },
    onProgress?: (message: string) => void,
  ) => {
    const replyChunks: string[] = [];
    let completedReplyText: string | null = null;
    let interactionRequired = false;
    let interactionSettled = false;
    let turnSettled = false;
    let deliverySettled = false;
    const pendingEvents: SessionStreamEvent[] = [];
    let flushTimer: ReturnType<typeof setTimeout> | null = null;

    const flushPending = () => {
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (pendingEvents.length === 0) return;
      const batch = pendingEvents.splice(0, pendingEvents.length);
      const freshBatch = batch.filter((event) => {
        const id = eventIdentity(event);
        if (!id) return true;
        if (seenEventIdsRef.current.has(id)) return false;
        seenEventIdsRef.current.add(id);
        return true;
      });
      if (freshBatch.length === 0) return;

      const receivedBatch = freshBatch as unknown as ReceivedEvent[];
      viewRef.current = foldEvents(viewRef.current, receivedBatch);
      let lifecycleChanged = false;
      for (const event of freshBatch) {
        const data = dataRecord(event);
        const received = event as unknown as ReceivedEvent;
        if (
          event.type === "response.submitted" ||
          event.type === "response.settled" ||
          event.type === "interaction.opened" ||
          event.type === "interaction.settled"
        ) lifecycleChanged = true;
        applyInteractionLifecycleEvent(received, lifecycleRef.current);

        if (event.type === "content.delta" && data.phase === "reply" && typeof data.delta === "string") {
          replyChunks.push(data.delta);
        }
        if (event.type === "content.completed" && data.phase === "reply" && typeof data.value === "string") {
          completedReplyText = data.value;
        }
        if (event.type === "interaction.opened") interactionRequired = true;
        if (event.type === "interaction.settled") interactionSettled = true;
        if (event.type === "turn.settled") turnSettled = true;
        const progress = activityFor(event);
        if (progress) onProgress?.(progress);

        if (event.type === "interaction.opened") {
          const request = data.request;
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
          const outcome = data.outcome;
          setStatus(typeof outcome === "string"
            ? `Agent request settled: ${outcome}.`
            : "Agent request settled.");
        }
        if (event.type === "turn.settled") {
          setStatus("Turn ended. Confirming delivery state…");
        }
        if (event.type === "delivery.settled" && data.deliveryId === response.deliveryId) {
          deliverySettled = true;
          setStatus("Ready for your next instruction.");
        }
      }

      setLines((current) => applyEventBatch(current, freshBatch));
      if (lifecycleChanged) {
        setAwaitingSettlementIds([...lifecycleRef.current.awaitingSettlement]);
        setInteractions(projectPendingInteractions(viewRef.current));
      }
    };

    for await (const event of response.stream()) {
      // Delivery-scoped terminal and interaction flags must survive a foreground
      // snapshot that already folded the same event into the transcript.
      if (event.type === "interaction.opened") interactionRequired = true;
      if (event.type === "interaction.settled") interactionSettled = true;
      if (event.type === "turn.settled") turnSettled = true;
      if (event.type === "delivery.settled" && dataRecord(event).deliveryId === response.deliveryId) {
        deliverySettled = true;
        setStatus("Ready for your next instruction.");
      }
      pendingEvents.push(event);
      if (pendingEvents.length >= 8) {
        flushPending();
      } else if (flushTimer === null) {
        // Preserve progressive rendering for low-volume streams while coalescing bursts.
        flushTimer = setTimeout(flushPending, 50);
      }

      if (event.type === "turn.settled") flushPending();
      if (event.type === "delivery.settled" && dataRecord(event).deliveryId === response.deliveryId) {
        flushPending();
        break;
      }
    }

    flushPending();
    const replyText = completedReplyText ?? replyChunks.join("");
    return { replyText: replyText.trim(), interactionRequired, interactionSettled, turnSettled, deliverySettled };
  }, []);
  const sendMessage = useCallback(async (
    message: string,
    voiceDelegationId?: string,
    onProgress?: (message: string) => void,
    screenshotsToAnalyze: readonly PickedScreenshot[] = [],
  ) => {
    const normalized = message.trim();
    if (!normalized) throw new Error("Enter an instruction before sending.");
    if (busyRef.current || submittingInteractionId !== null) {
      throw new Error("The agent is already processing a request.");
    }

    busyRef.current = true;
    setBusy(true);
    setError(null);
    setLines((current) => [...current, {
      id: `user:${Date.now()}`,
      role: "user",
      text: screenshotsToAnalyze.length > 0
        ? `${normalized} [${screenshotsToAnalyze.length} screenshot(s) attached]`
        : normalized,
    }]);
    setStatus(screenshotsToAnalyze.length > 0 ? "Analyzing screenshots…" : "Sending to the agent…");

    let screenshotAnalysisCompleted = false;
    try {
      let agentMessage = normalized;
      if (screenshotsToAnalyze.length > 0) {
        const token = await props.getAccessToken();
        if (!token) throw new Error("Your sign-in has expired. Sign in again.");
        const response = await props.fetch(
          `${props.baseUrl.replace(/\/+$/, "")}/api/vision/analyze`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
              "x-engineering-director-tenant": props.tenantId,
              "x-engineering-director-workspace": props.workspaceId,
            },
            body: JSON.stringify({
              instruction: normalized,
              images: screenshotsToAnalyze.map(({ mimeType, base64 }) => ({ mimeType, base64 })),
            }),
          },
        );
        const payload = await response.json().catch(() => ({})) as { analysis?: string; error?: string };
        if (!response.ok || typeof payload.analysis !== "string" || !payload.analysis.trim()) {
          throw new Error(payload.error ?? "Screenshot analysis could not be completed.");
        }
        agentMessage = buildScreenshotEvidenceMessage(normalized, payload.analysis);
        screenshotAnalysisCompleted = true;
      }

      let session;
      let response;
      if (sessionId) {
        session = client.sessions.attach(sessionId);
        response = await session.send(agentMessage);
      } else {
        const created = await client.sessions.create({ message: agentMessage });
        session = created.session;
        response = created.delivery;
        seenEventIdsRef.current = new Set();
        viewRef.current = emptySessionView();
        lifecycleRef.current = createInteractionLifecycle();
        setInteractions([]);
        setAwaitingSettlementIds([]);
        setSessionId(session.id);
        setVoiceTranscriptScope(session.id);
        transcriptWriteQueueRef.current = transcriptWriteQueueRef.current
          .catch(() => undefined)
          .then(() => props.storage.deleteItemAsync(mobileVoiceTranscriptStorageKey(props.tenantId, props.workspaceId, "draft")))
          .catch(() => {
            setError("The previous voice transcript draft could not be cleared from this device.");
          });
        try {
          await props.storage.setItemAsync(activeSessionStorageKey, session.id);
        } catch (caught) {
          // Session creation already succeeded. Do not abandon its live delivery just
          // because this device could not persist the pointer for a future restart.
          setError(caught instanceof Error
            ? `The agent session was created, but could not be saved on this device: ${caught.message}`
            : "The agent session was created, but could not be saved on this device. Keep this screen open to continue.");
        }
      }
      setStatus("Agent is working…");
      const result = await consume(response, onProgress);

      // A stream can close normally without carrying turn.settled. Reconcile the
      // authoritative session snapshot before leaving the UI in a working state.
      // This also recovers any reply events that were missed by the live stream.
      if (!result.turnSettled && session) {
        setStatus("Response stream ended. Checking the saved session…");
        try {
          const snapshot = await session.snapshot();
          const snapshotEvents = snapshot.events as unknown as SessionStreamEvent[];
          seenEventIdsRef.current = snapshotEventIdentities(snapshotEvents);
          const received = snapshot.events as unknown as ReceivedEvent[];
          viewRef.current = foldEvents(emptySessionView(), received);
          lifecycleRef.current = createInteractionLifecycle(received);
          setAwaitingSettlementIds([...lifecycleRef.current.awaitingSettlement]);
          setInteractions(projectPendingInteractions(viewRef.current));
          setLines(applyEventBatch([], snapshotEvents));
          const confirmedSettled = snapshot.events.some((event) => event.type === "turn.settled");
          setStatus(confirmedSettled
            ? "Ready for your next instruction."
            : "Response stream closed, but the agent's completion is unconfirmed.");
        } catch (snapshotError) {
          setStatus("Response stream closed. Could not confirm the agent's final state.");
          setError(snapshotError instanceof Error
            ? `The final session snapshot could not be loaded: ${snapshotError.message}`
            : "The final session snapshot could not be loaded.");
        }
      }

      if (voiceDelegationId && result.interactionRequired) {
        pendingVoiceDelegationRef.current = voiceDelegationId;
      }
      return result;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The agent request failed.");
      setStatus(screenshotsToAnalyze.length > 0
        ? screenshotAnalysisCompleted
          ? "Screenshot analysis completed, but the agent message could not be delivered."
          : "Screenshot analysis could not be completed. Your message was not sent."
        : "Connection interrupted. Your server-side session may still be running.");
      throw caught;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [activeSessionStorageKey, client, consume, props.baseUrl, props.fetch, props.getAccessToken, props.storage, props.tenantId, props.workspaceId, sessionId, submittingInteractionId]);

  const pickScreenshots = useCallback(async () => {
    if (busy || submittingInteractionId !== null || busyRef.current) return;
    setError(null);
    try {
      const selected = await ImagePicker.pickImagesAsync();
      if (selected.length === 0) return;
      const combined = [...screenshots, ...selected];
      if (combined.length > 3) throw new Error("Attach no more than 3 screenshots at once.");
      if (combined.some((item) => item.byteLength < 1 || item.byteLength > 2_000_000)) {
        throw new Error("Each screenshot must be 2 MB or smaller and cannot be empty.");
      }
      if (combined.reduce((sum, item) => sum + item.byteLength, 0) > 2_800_000) {
        throw new Error("The combined screenshot size must be 2.8 MB or less.");
      }
      const additions = selected.map((item, index) => ({ ...item, id: `${item.uri}:${item.byteLength}:${Date.now()}:${index}` }));
      setScreenshots((current) => [...current, ...additions]);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The screenshots could not be selected.");
    }
  }, [busy, screenshots, submittingInteractionId]);

  const send = useCallback(async () => {
    const message = draft.trim();
    if ((!message && screenshots.length === 0) || busy || submittingInteractionId !== null) return;
    try {
      await sendMessage(message || "Please inspect the attached screenshots.", undefined, undefined, screenshots);
      setDraft("");
      setScreenshots([]);
    } catch {
      // The shared sender has already surfaced the error in the workspace.
    }
  }, [busy, draft, screenshots, sendMessage, submittingInteractionId]);

  const handleVoiceTask = useCallback((
    message: string,
    delegationId: string,
  ) => handleLiveVoiceTask({
    message,
    delegationId,
    hasOpenInteractions: openInteractions(viewRef.current).length > 0,
    pendingVoiceDelegationRef,
    pendingVoiceControllerRef,
    voiceController: voiceControllerRef.current,
    appendVoiceTaskContext,
    sendMessage,
  }), [appendVoiceTaskContext, sendMessage]);

  const setVoiceController = useCallback((controller: LiveVoiceController | null) => {
    voiceControllerRef.current = controller;
    setVoiceActive(controller !== null);
  }, []);

  const answerInteraction = useCallback(async (answer: Answer) => {
    if (!sessionId || submittingInteractionId !== null || busy) return;
    setSubmittingInteractionId(answer.interactionId);
    setError(null);
    setStatus("Sending your response…");
    try {
      const session = client.sessions.attach(sessionId);
      const delivery = await session.respond([answer]);
      setStatus("Response submitted. Waiting for authoritative confirmation…");
      const pendingDelegationId = pendingVoiceDelegationRef.current;
      const pendingVoiceController = pendingVoiceControllerRef.current;
      const result = await consume(
        delivery,
        pendingDelegationId
          ? (progress) => {
              appendVoiceTaskContext("Progress after approval: " + progress);
            }
          : undefined,
      );
      if (pendingDelegationId && result.interactionSettled) {
        pendingVoiceController?.sendCommentary(
          pendingDelegationId,
          result.replyText || "Your response was recorded. The agent is continuing.",
        );
      }
      if (pendingDelegationId && result.turnSettled) {
        appendVoiceTaskContext("Task completed after approval: " + (result.replyText || "The agent confirmed its turn is complete."));
        pendingVoiceDelegationRef.current = null;
        pendingVoiceControllerRef.current = null;
      } else if (pendingDelegationId && result.interactionSettled) {
        appendVoiceTaskContext("The agent accepted the approval response and is continuing work.");
      }
    } catch (caught) {
      if (pendingVoiceDelegationRef.current) {
        appendVoiceTaskContext("Approval response processing was interrupted. The current task state is uncertain; check the workspace.");
      }
      setError(caught instanceof Error ? caught.message : "Your response could not be submitted.");
      setStatus("The request remains pending unless the agent service confirms otherwise.");
    } finally {
      setSubmittingInteractionId(null);
    }
  }, [appendVoiceTaskContext, busy, client, consume, sessionId, submittingInteractionId]);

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
    if (busy || submittingInteractionId !== null || voiceActive) return;
    try {
      await transcriptWriteQueueRef.current.catch(() => undefined);
      const oldScope = voiceTranscriptScope ?? sessionId ?? "draft";
      await props.storage.deleteItemAsync(mobileVoiceTranscriptStorageKey(props.tenantId, props.workspaceId, oldScope));
      await props.storage.deleteItemAsync(activeSessionStorageKey);
      pendingVoiceDelegationRef.current = null;
      pendingVoiceControllerRef.current = null;
      viewRef.current = emptySessionView();
      lifecycleRef.current = createInteractionLifecycle();
      seenEventIdsRef.current = new Set();
      setAwaitingSettlementIds([]);
      setInteractions([]);
      setSessionId(null);
      setVoiceTranscript([]);
      setVoiceTranscriptScope("draft");
      setVoiceTranscriptReady(true);
      setLines([]);
      setDraft("");
      setScreenshots([]);
      setError(null);
      setStatus("New conversation ready. The previous server-side session remains available.");
    } catch {
      setError("Could not clear the saved session pointer or local voice transcript.");
    }
  }, [activeSessionStorageKey, busy, props.storage, props.tenantId, props.workspaceId, sessionId, submittingInteractionId, voiceActive, voiceTranscriptScope]);

  const confirmClearChat = useCallback(() => {
    Alert.alert(
      "Clear this chat?",
      "This clears the conversation from this device and starts a fresh chat. The previous server-side session is not deleted.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Clear chat", style: "destructive", onPress: () => void newSession() },
      ],
    );
  }, [newSession]);

  return (
    <View style={styles.panel}>
      <View style={styles.header}>
        <View style={styles.headingCopy}>
          <Text style={styles.title}>AutoDev</Text>
        </View>
        <View style={styles.headerActions}>
          <Pressable accessibilityRole="button" disabled={busy || submittingInteractionId !== null} onPress={() => void pickScreenshots()} style={styles.smallButton}>
            <Text style={styles.smallButtonText}>Attach</Text>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={busy || submittingInteractionId !== null || !voiceTranscriptReady || voiceActive} onPress={() => void newSession()} style={styles.smallButton}>
            <Text style={styles.smallButtonText}>New chat</Text>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={busy || submittingInteractionId !== null || !voiceTranscriptReady || voiceActive || (lines.length === 0 && !sessionId && screenshots.length === 0 && !draft)} onPress={confirmClearChat} style={styles.smallButton}>
            <Text style={styles.smallButtonText}>Clear chat</Text>
          </Pressable>
        </View>
      </View>
      {modelMenuOpen ? <View style={styles.modelMenu}>{FREE_AGENT_MODELS.map((model) => <Pressable key={model.id} accessibilityRole="button" accessibilityState={{ selected: model.id === modelId }} onPress={() => void updateModelPreference(model.id)} style={[styles.modelOption, model.id === modelId && styles.modelOptionSelected]}><Text style={styles.modelOptionText}>{model.label}</Text><Text style={styles.modelOptionDescription}>{model.description}</Text></Pressable>)}</View> : null}
      {modelId === DEFAULT_AGENT_MODEL ? <Text style={styles.status}>Nemotron's free NVIDIA endpoint warns against sending confidential information or personal data; session data may be logged. Do not include secrets or sensitive source material.</Text> : null}
      {quota?.available && typeof quota.remaining === "number" && typeof quota.limit === "number" ? (
        <Text style={styles.status}>OpenRouter daily requests: {quota.used ?? Math.max(0, quota.limit - quota.remaining)} of {quota.limit} used, {quota.remaining} remaining. {quota.resetAt ? "Resets " + new Date(quota.resetAt).toLocaleTimeString() + "." : ""}</Text>
      ) : quota && !quota.available ? (
        <Text style={styles.status}>OpenRouter quota status unavailable. Requests pause if the server cannot verify quota.</Text>
      ) : null}
      {busy ? <Text accessibilityLiveRegion="polite" accessibilityLabel={`${status.replace(/[.…]+$/, "")}, agent working`} style={styles.status}>{status.replace(/[.…]+$/, "")}<WorkingDots /></Text> : <Text style={styles.status}>{status}</Text>}
      {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}

      <FlatList
        ref={transcriptRef}
        style={styles.transcript}
        contentContainerStyle={styles.transcriptContent}
        data={lines}
        keyExtractor={(line) => line.id}
        initialNumToRender={16}
        maxToRenderPerBatch={8}
        windowSize={7}
        updateCellsBatchingPeriod={50}
        onContentSizeChange={followTranscript}
        onLayout={followTranscript}
        onScroll={handleTranscriptScroll}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={(
          <Text style={styles.empty}>Describe what you want to build, inspect, or fix. The agent will work in the selected workspace.</Text>
        )}
        renderItem={({ item: line }) => (
          <View style={[
            styles.message,
            line.role === "user" ? styles.userMessage : null,
            line.role === "activity" ? styles.activityMessage : null,
          ]}>
            <Text style={[styles.messageRole, line.role === "user" ? styles.userRole : line.role === "activity" ? styles.activityRole : styles.assistantRole]}>
              {line.role === "user" ? "› YOU" : line.role === "activity" ? "• SYSTEM" : "◆ AUTODEV"}
            </Text>
            <Text style={[styles.messageText, line.role === "activity" && styles.activityText]}>{renderTerminalText(line.text, line.role)}</Text>
          </View>
        )}
      />

      {screenshots.length > 0 ? (
        <View style={styles.screenshotList}>
          {screenshots.map((screenshot) => (
            <View key={screenshot.id} style={styles.screenshotItem}>
              <Image
                source={{ uri: `data:${screenshot.mimeType};base64,${screenshot.base64}` }}
                style={styles.screenshotImage}
                resizeMode="contain"
                accessibilityLabel={screenshot.name}
              />
              <View style={styles.screenshotCopy}>
                <Text style={styles.screenshotName} numberOfLines={1}>{screenshot.name}</Text>
                <Pressable accessibilityRole="button" disabled={busy} onPress={() => setScreenshots((current) => current.filter((item) => item.id !== screenshot.id))}>
                  <Text style={styles.removeScreenshot}>Remove</Text>
                </Pressable>
              </View>
            </View>
          ))}
        </View>
      ) : null}
      <View style={styles.composerRow}>
        <TextInput
          accessibilityLabel="Message the engineering agent"
          editable={!busy && submittingInteractionId === null}
          returnKeyType="send"
          blurOnSubmit={false}
          onSubmitEditing={() => void send()}
          placeholder="› Enter command or instruction…"
          placeholderTextColor="#8FB7CA"
          selectionColor="#5FD7FF"
          value={draft}
          onChangeText={setDraft}
          style={styles.input}
        />
        <View style={styles.composerActions}>
          <Pressable accessibilityRole="button" disabled={busy || submittingInteractionId !== null || (!draft.trim() && screenshots.length === 0)} onPress={() => void send()} style={[styles.sendButton, (busy || submittingInteractionId !== null || (!draft.trim() && screenshots.length === 0)) && styles.disabled]}>
            <Text style={styles.sendText}>{busy ? "Working" : "Send"}</Text>
          </Pressable>
          {busy ? (
            <Pressable accessibilityRole="button" disabled={!sessionId} onPress={() => void cancel()} style={[styles.cancelButton, !sessionId && styles.disabled]}>
              <Text style={styles.cancelText}>Stop</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
      {busy ? <ActivityIndicator style={styles.spinner} color="#6F879B" /> : null}
      <NativeInteractionQueue
        interactions={interactions}
        awaitingSettlementIds={awaitingSettlementIds}
        submittingInteractionId={submittingInteractionId}
        onAnswer={answerInteraction}
      />
      {VOICE_FEATURES_ENABLED ? (
        <>
        <LiveVoiceControls
          baseUrl={props.baseUrl}
          tenantId={props.tenantId}
          voice={voiceId}
          onVoiceChange={changeVoice}
          getAccessToken={props.getAccessToken}
          fetch={props.fetch}
          enabled={voiceTranscriptReady}
          initialTranscript={voiceTranscript}
          onTask={handleVoiceTask}
          onTranscript={handleVoiceTranscript}
          onReady={setVoiceController}
        />
        <OfflineSpeechControls
          baseUrl={props.baseUrl}
          tenantId={props.tenantId}
          getAccessToken={props.getAccessToken}
          fetch={props.fetch}
          onSendTranscript={async (transcript) => {
            const result = await sendMessage(transcript);
            return {
              replyText: result.replyText,
              interactionRequired: result.interactionRequired,
            };
          }}
        />
        {voiceTranscript.length > 0 ? (
          <View style={styles.voiceTranscriptPanel}>
            <Text style={styles.voiceTranscriptTitle}>Recent voice transcript</Text>
            <Text style={styles.caption}>Recent text is cached securely on this device for recovery. Microphone audio is not written to local storage. Starting a new chat clears this local transcript copy.</Text>
            {voiceTranscript.slice(-6).map((fragment, index) => (
              <View key={`${fragment.role}:${fragment.startMs}:${index}`} style={styles.voiceTranscriptLine}>
                <Text style={styles.voiceTranscriptSpeaker}>{fragment.role === "user" ? "You" : "Assistant"}</Text>
                <Text style={styles.voiceTranscriptText}>{fragment.text}</Text>
              </View>
            ))}
          </View>
        ) : null}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  voiceTranscriptPanel: {
    maxHeight: 190,
    marginTop: 8,
    marginBottom: 8,
    padding: 10,
    borderRadius: 2,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#EDF0F2",
  },
  voiceTranscriptTitle: { color: "#526879", fontSize: 10, fontWeight: "800", marginBottom: 5 },
  voiceTranscriptLine: { marginTop: 4 },
  voiceTranscriptSpeaker: { color: "#71818D", fontSize: 9, fontWeight: "800" },
  voiceTranscriptText: { color: "#344B5C", fontSize: 11, lineHeight: 16 },

  screenshotActions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, marginTop: 10 },
  screenshotList: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 },
  screenshotItem: { width: 112, borderWidth: 1, borderColor: "#D5DDE3", borderRadius: 2, padding: 6, backgroundColor: "#FFFFFF" },
  screenshotImage: { width: 98, height: 72, backgroundColor: "#F1F5F7", borderRadius: 2 },
  screenshotCopy: { marginTop: 5, gap: 4 },
  screenshotName: { color: "#526879", fontSize: 9 },
  removeScreenshot: { color: "#69757E", fontSize: 10, fontWeight: "600" },
  panel: { flex: 1, minHeight: 0, backgroundColor: "#101820", borderColor: "#263642", borderWidth: 1, borderRadius: 8, padding: 10, marginBottom: 0 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8, paddingHorizontal: 2 },
  headingCopy: { flex: 1 },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 6 },
  title: { color: "#E5EDF2", fontSize: 14, fontWeight: "700", letterSpacing: 0.2 },
  modelCaption: { color: "#82939F", fontSize: 9, marginTop: 4 },
  modelButton: { alignSelf: "flex-start", marginTop: 4, backgroundColor: "#1B2A34", borderColor: "#456071", borderWidth: 1, borderRadius: 5, paddingHorizontal: 8, paddingVertical: 5 },
  modelButtonText: { color: "#9FE8C1", fontSize: 10, fontWeight: "700" },
  modelMenu: { borderWidth: 1, borderColor: "#456071", borderRadius: 5, backgroundColor: "#13212A", marginBottom: 8, overflow: "hidden" },
  modelOption: { paddingHorizontal: 10, paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: "#263B48" },
  modelOptionSelected: { backgroundColor: "#1D382E" },
  modelOptionText: { color: "#E5EDF2", fontSize: 11, fontWeight: "700" },
  modelOptionDescription: { color: "#82939F", fontSize: 9, marginTop: 3 },
  caption: { color: "#82939F", fontSize: 10, marginTop: 4 },
  smallButton: { backgroundColor: "#1B2A34", borderColor: "#354955", borderWidth: 1, borderRadius: 5, paddingHorizontal: 10, paddingVertical: 7 },
  smallButtonText: { color: "#C3D1DA", fontSize: 11, fontWeight: "700" },
  transcript: { flex: 1, minHeight: 0, borderWidth: 1, borderColor: "#263B48", borderRadius: 5, backgroundColor: "#081118" },
  transcriptContent: { paddingVertical: 16, paddingHorizontal: 14, gap: 12, flexGrow: 1 },
  empty: { color: "#8EA1AD", fontSize: 13, lineHeight: 21, paddingVertical: 10, fontFamily: "monospace" },
  message: { backgroundColor: "transparent", borderColor: "transparent", borderWidth: 0, borderRadius: 2, padding: 4 },
  userMessage: { backgroundColor: "#15232C", borderColor: "#263B48", borderWidth: 1, borderRadius: 5, padding: 10 },
  activityMessage: { backgroundColor: "transparent", paddingVertical: 4, paddingHorizontal: 2 },
  messageRole: { fontSize: 9, fontWeight: "800", letterSpacing: 1, marginBottom: 6, fontFamily: "monospace" },
  userRole: { color: "#5FD7FF" },
  assistantRole: { color: "#7CFFB2" },
  activityRole: { color: "#FFD75F" },
  messageText: { color: "#E8F1FF", fontSize: 12, lineHeight: 19, fontFamily: "monospace" },
  activityText: { color: "#A8C7D8", fontSize: 10, lineHeight: 16, fontFamily: "monospace" },
  status: { color: "#5FFF87", fontSize: 10, marginTop: 8, fontFamily: "monospace" },
  workingDots: { color: "#5FFF87", fontSize: 10, fontFamily: "monospace" },
  error: { color: "#FF6B81", fontSize: 12, lineHeight: 18, marginTop: 8 },
  composerRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 8, padding: 7, borderWidth: 1, borderColor: "#263B48", borderRadius: 5, backgroundColor: "#0B151C" },
  composerActions: { gap: 6, alignItems: "stretch" },
  input: { flex: 1, minHeight: 44, color: "#E1EAF0", backgroundColor: "transparent", borderWidth: 0, paddingHorizontal: 8, paddingVertical: 8, fontSize: 13, fontFamily: "monospace" },
  actions: { flexDirection: "row", gap: 8, marginTop: 10 },
  sendButton: { minWidth: 72, backgroundColor: "#176B45", borderColor: "#35D98A", borderWidth: 1, minHeight: 42, borderRadius: 5, alignItems: "center", justifyContent: "center", paddingHorizontal: 12 },
  sendText: { color: "#FFFFFF", fontSize: 11, fontWeight: "900" },
  cancelButton: { backgroundColor: "#2A2021", borderColor: "#694448", borderWidth: 1, minHeight: 38, minWidth: 66, borderRadius: 5, alignItems: "center", justifyContent: "center" },
  cancelText: { color: "#F0C8CB", fontSize: 12, fontWeight: "800" },
  disabled: { opacity: 0.45 },
  spinner: { marginTop: 12 },
});
