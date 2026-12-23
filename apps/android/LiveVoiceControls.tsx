import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Pressable, StyleSheet, Text, View } from "react-native";
import {
  LiveVoiceSession,
  type LiveVoiceController,
  type LiveVoiceStatus,
  type LiveVoiceTaskResult,
} from "./LiveVoiceSession";

type Props = {
  baseUrl: string;
  tenantId: string;
  getAccessToken: () => Promise<string | null>;
  fetch: typeof globalThis.fetch;
  onTask: (message: string, delegationId: string) => Promise<LiveVoiceTaskResult>;
  onReady: (controller: LiveVoiceController | null) => void;
};

const STATUS_LABELS: Record<LiveVoiceStatus, string> = {
  idle: "Voice off",
  connecting: "Connecting to voice…",
  listening: "Listening",
  reconnecting: "Reconnecting…",
  closing: "Disconnecting…",
  error: "Voice unavailable",
};

export function LiveVoiceControls(props: Props) {
  const [status, setStatus] = useState<LiveVoiceStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const sessionRef = useRef<LiveVoiceSession | null>(null);
  const startingRef = useRef(false);
  const onReadyRef = useRef(props.onReady);

  useEffect(() => {
    onReadyRef.current = props.onReady;
  }, [props.onReady]);

  const start = useCallback(async () => {
    if (sessionRef.current || startingRef.current) return;
    startingRef.current = true;
    setError(null);
    setStatus("connecting");

    const session = new LiveVoiceSession({
      baseUrl: props.baseUrl,
      tenantId: props.tenantId,
      getAccessToken: props.getAccessToken,
      fetch: props.fetch,
      onTask: props.onTask,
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
  }, [props.baseUrl, props.fetch, props.getAccessToken, props.onTask, props.tenantId]);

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

  const active = status === "connecting" || status === "listening" || status === "reconnecting";
  const disabled = status === "connecting" || status === "closing";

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
        <Text style={styles.costNote}>Microphone is active while voice is on. Live audio may incur provider usage charges.</Text>
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      </View>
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
