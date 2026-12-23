import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { getLiveVoice, LIVE_VOICE_CATALOG, type LiveVoiceId } from "../../src/voice/voice-catalog";
import {
  LiveVoiceSession,
  type LiveVoiceController,
  type LiveVoiceStatus,
  type LiveVoiceTaskResult,
} from "./LiveVoiceSession";
import type { LiveTranscriptDelta } from "../../src/mobile/live-voice-protocol";

type Props = {
  baseUrl: string;
  tenantId: string;
  voice: LiveVoiceId;
  onVoiceChange: (voice: LiveVoiceId) => void;
  getAccessToken: () => Promise<string | null>;
  fetch: typeof globalThis.fetch;
  onTask: (message: string, delegationId: string, onProgress: (content: string) => void) => Promise<LiveVoiceTaskResult>;
  onTranscript: (fragment: LiveTranscriptDelta) => void;
  initialTranscript: LiveTranscriptDelta[];
  enabled: boolean;
  onReady: (controller: LiveVoiceController | null) => void;
};

const STATUS_LABELS: Record<LiveVoiceStatus, string> = {
  idle: "Voice off",
  connecting: "Connecting to voice…",
  listening: "Listening",
  speaking: "Speaking",
  reconnecting: "Reconnecting…",
  closing: "Disconnecting…",
  error: "Voice unavailable",
};

export function LiveVoiceControls(props: Props) {
  const [status, setStatus] = useState<LiveVoiceStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [voicePickerVisible, setVoicePickerVisible] = useState(false);
  const sessionRef = useRef<LiveVoiceSession | null>(null);
  const startingRef = useRef(false);
  const onReadyRef = useRef(props.onReady);

  useEffect(() => {
    onReadyRef.current = props.onReady;
  }, [props.onReady]);

  const start = useCallback(async () => {
    if (!props.enabled || sessionRef.current || startingRef.current) return;
    startingRef.current = true;
    setError(null);
    setStatus("connecting");

    const session = new LiveVoiceSession({
      baseUrl: props.baseUrl,
      tenantId: props.tenantId,
      voice: props.voice,
      getAccessToken: props.getAccessToken,
      fetch: props.fetch,
      initialTranscript: props.initialTranscript,
      onTask: props.onTask,
      onTranscript: props.onTranscript,
      onStatus: (nextStatus) => {
        setStatus(nextStatus);
        if (nextStatus === "error" || nextStatus === "idle") {
          const current = sessionRef.current;
          sessionRef.current = null;
          onReadyRef.current(null);
          if (current && nextStatus === "error") void current.stop();
        }
      },
      onError: setError,
    });
    sessionRef.current = session;
    onReadyRef.current(session);

    try {
      await session.start();
    } catch (caught) {
      sessionRef.current = null;
      onReadyRef.current(null);
      await session.stop();
      setError(caught instanceof Error ? caught.message : "The voice session could not be started.");
      setStatus("error");
    } finally {
      startingRef.current = false;
    }
  }, [props.enabled, props.baseUrl, props.tenantId, props.voice, props.getAccessToken, props.fetch, props.initialTranscript, props.onTask, props.onTranscript]);

  const stop = useCallback(async () => {
    const session = sessionRef.current;
    if (!session) return;
    sessionRef.current = null;
    onReadyRef.current(null);
    await session.stop();
    setStatus("idle");
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active" && sessionRef.current) void stop();
    });
    return () => subscription.remove();
  }, [stop]);

  useEffect(() => () => {
    const session = sessionRef.current;
    sessionRef.current = null;
    onReadyRef.current(null);
    if (session) void session.stop();
  }, []);

  const active = status === "connecting" || status === "listening" || status === "speaking" || status === "reconnecting";
  const disabled = !props.enabled || status === "connecting" || status === "closing";

  return (
    <View style={styles.container}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={active ? "End voice conversation" : "Start voice conversation"}
        disabled={disabled}
        onPress={() => void (active ? stop() : start())}
        style={[styles.button, active ? styles.activeButton : null, disabled && styles.disabled]}
      >
        <Text style={[styles.buttonText, active ? styles.activeButtonText : null]}>
          {active || status === "closing" ? "End voice" : "Start voice"}
        </Text>
      </Pressable>
      <View style={styles.statusBlock}>
        <Text accessibilityLiveRegion="polite" style={styles.status}>{STATUS_LABELS[status]}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Choose voice. Current voice ${getLiveVoice(props.voice).label}`}
          disabled={active || disabled}
          onPress={() => setVoicePickerVisible(true)}
          style={[styles.voiceButton, (active || disabled) && styles.voiceButtonDisabled]}
        >
          <Text style={styles.voiceButtonText}>Voice: {getLiveVoice(props.voice).label} · {getLiveVoice(props.voice).language}</Text>
        </Pressable>
        <Text style={styles.costNote}>Microphone is active while voice is on. Live audio may incur provider usage charges.</Text>
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      </View>
      <Modal
        visible={voicePickerVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setVoicePickerVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalPanel}>
            <Text style={styles.modalTitle}>Choose a voice</Text>
            <Text style={styles.modalDescription}>The selection applies to your next voice session.</Text>
            <ScrollView style={styles.voiceList}>
              {LIVE_VOICE_CATALOG.map((item) => (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: item.id === props.voice }}
                  onPress={() => {
                    props.onVoiceChange(item.id);
                    setVoicePickerVisible(false);
                  }}
                  style={[styles.voiceOption, item.id === props.voice && styles.voiceOptionSelected]}
                >
                  <View style={styles.voiceOptionText}>
                    <Text style={styles.voiceOptionLabel}>{item.label}</Text>
                    <Text style={styles.voiceOptionMeta}>{item.language} · {item.region}</Text>
                  </View>
                  {item.id === props.voice ? <Text style={styles.selectedMark}>Selected</Text> : null}
                </Pressable>
              ))}
            </ScrollView>
            <Pressable
              accessibilityRole="button"
              onPress={() => setVoicePickerVisible(false)}
              style={styles.modalClose}
            >
              <Text style={styles.modalCloseText}>Close</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 12,
    marginBottom: 4,
  },
  button: {
    minWidth: 104,
    minHeight: 42,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#5C788F",
    backgroundColor: "#E8F0F5",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
  },
  activeButton: {
    backgroundColor: "#9A555B",
    borderColor: "#86474D",
  },
  buttonText: {
    color: "#355064",
    fontSize: 12,
    fontWeight: "800",
  },
  activeButtonText: {
    color: "#FFFFFF",
  },
  disabled: {
    opacity: 0.5,
  },
  statusBlock: {
    flex: 1,
  },
  voiceButton: {
    alignSelf: "flex-start",
    paddingVertical: 3,
    paddingHorizontal: 7,
    marginTop: 3,
    borderRadius: 7,
    backgroundColor: "#EEF2F5",
  },
  voiceButtonDisabled: { opacity: 0.65 },
  voiceButtonText: { color: "#496174", fontSize: 10, fontWeight: "700" },
  modalBackdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(12, 24, 34, 0.48)",
  },
  modalPanel: {
    maxHeight: "82%",
    backgroundColor: "#FFFFFF",
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    padding: 18,
  },
  modalTitle: { color: "#253A4A", fontSize: 18, fontWeight: "800" },
  modalDescription: { color: "#73818C", fontSize: 12, marginTop: 4, marginBottom: 10 },
  voiceList: { flexGrow: 0 },
  voiceOption: {
    minHeight: 54,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  voiceOptionSelected: { backgroundColor: "#EAF1F5" },
  voiceOptionText: { flex: 1 },
  voiceOptionLabel: { color: "#2E4556", fontSize: 14, fontWeight: "700" },
  voiceOptionMeta: { color: "#7C8993", fontSize: 11, marginTop: 2 },
  selectedMark: { color: "#356B52", fontSize: 10, fontWeight: "800" },
  modalClose: {
    minHeight: 42,
    marginTop: 10,
    borderRadius: 10,
    backgroundColor: "#304D61",
    alignItems: "center",
    justifyContent: "center",
  },
  modalCloseText: { color: "#FFFFFF", fontSize: 13, fontWeight: "800" },
  status: {
    color: "#788590",
    fontSize: 11,
  },
  costNote: {
    color: "#9AA5AD",
    fontSize: 9,
    marginTop: 2,
  },
  error: {
    color: "#B64C52",
    fontSize: 11,
    lineHeight: 16,
    marginTop: 3,
  },
});
