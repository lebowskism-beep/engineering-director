import { useCallback, useEffect, useState } from "react";
import {
  PermissionsAndroid,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import OfflineSpeechModule from "./modules/ed-offline-speech";
import type { OfflineSpeechCapabilities } from "./modules/ed-offline-speech";

type OfflineSpeechControlsProps = {
  baseUrl: string;
  tenantId: string;
  getAccessToken: () => Promise<string | null>;
  fetch: typeof globalThis.fetch;
  onSendTranscript: (transcript: string) => Promise<{
    replyText: string;
    interactionRequired: boolean;
  }>;
};

export function OfflineSpeechControls(props: OfflineSpeechControlsProps) {
  const localeTag = Intl.DateTimeFormat().resolvedOptions().locale || "en-US";
  const [capabilities, setCapabilities] = useState<OfflineSpeechCapabilities | null>(null);
  const [transcript, setTranscript] = useState("");
  const [state, setState] = useState("checking");
  const [error, setError] = useState<string | null>(null);
  const [localAgentReady, setLocalAgentReady] = useState(false);
  const [localAgentStatus, setLocalAgentStatus] = useState("checking");

  const refreshCapabilities = useCallback(async () => {
    try {
      const next = await OfflineSpeechModule.getCapabilitiesAsync();
      setCapabilities(next);
      setState("idle");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not inspect offline speech capabilities.");
      setState("unavailable");
      setCapabilities(null);
    }

    try {
      const token = await props.getAccessToken();
      if (!token) throw new Error("Sign in to check local agent availability.");
      const endpoint = new URL("/api/local-model/status", props.baseUrl).toString();
      const response = await props.fetch(endpoint, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "x-engineering-director-tenant": props.tenantId,
        },
      });
      const status = await response.json() as {
        mode?: string;
        available?: boolean;
      };
      if (!response.ok && status.mode !== "local") {
        throw new Error("The server could not verify local model configuration.");
      }
      const ready = response.ok && status.mode === "local" && status.available === true;
      setLocalAgentReady(ready);
      setLocalAgentStatus(ready
        ? "Local reasoning model: ready"
        : status.mode === "local"
          ? "Local reasoning model: unavailable"
          : "Local reasoning model: not selected on server");
    } catch (cause) {
      setLocalAgentReady(false);
      setLocalAgentStatus("Local reasoning model: status check failed");
      setError(cause instanceof Error ? cause.message : "Could not verify local agent availability.");
    }
  }, [props.baseUrl, props.fetch, props.getAccessToken, props.tenantId]);

  useEffect(() => {
    const transcriptSubscription = OfflineSpeechModule.addListener(
      "onPartialResult",
      (event) => setTranscript(event.transcript),
    );
    const stateSubscription = OfflineSpeechModule.addListener(
      "onSpeechState",
      (event) => setState(event.state),
    );
    void refreshCapabilities();

    return () => {
      transcriptSubscription.remove();
      stateSubscription.remove();
      OfflineSpeechModule.cancelListening();
      OfflineSpeechModule.stopSpeaking();
    };
  }, [refreshCapabilities]);

  const canRecognize = capabilities?.onDeviceRecognitionAvailable === true;
  const canSpeak = capabilities?.localTextToSpeechAvailable === true;

  const handoffTranscript = useCallback(async (value: string) => {
    const normalized = value.trim();
    if (!normalized || !localAgentReady) return;
    if (!canSpeak) {
      setError("Install an offline text-to-speech voice before using local voice conversation.");
      return;
    }
    setError(null);
    setState("sending");
    try {
      const result = await props.onSendTranscript(normalized);
      const fullReply = result.replyText.trim() || (
        result.interactionRequired
          ? "I need your approval or input. Please review the request on screen."
          : ""
      );
      const spokenReply = fullReply.length > 1_200
        ? fullReply.slice(0, 1_200) + ". The spoken response was shortened. See the transcript for the full answer."
        : fullReply;
      if (spokenReply) {
        setState("speaking");
        await OfflineSpeechModule.speakAsync(spokenReply, localeTag);
      }
      setState("idle");
    } catch (cause) {
      setState("idle");
      setError(cause instanceof Error ? cause.message : "The local agent request failed.");
    }
  }, [canSpeak, localAgentReady, localeTag, props.onSendTranscript]);

  const startListening = useCallback(async (sendToAgent = false) => {
    setError(null);
    if (sendToAgent && !localAgentReady) {
      setError("The server-configured local reasoning model is not ready.");
      return;
    }
    if (sendToAgent && !canSpeak) {
      setError("Install an offline text-to-speech voice before using local voice conversation.");
      return;
    }
    if (Platform.OS !== "android") {
      setError("Offline speech is supported only on Android.");
      return;
    }

    try {
      const permission = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
        {
          title: "Microphone permission",
          message: "Engineering Director uses the microphone for on-device speech recognition.",
          buttonPositive: "Allow",
          buttonNegative: "Not now",
        },
      );
      if (permission !== PermissionsAndroid.RESULTS.GRANTED) {
        setError("Microphone permission was not granted.");
        return;
      }

      const current = await OfflineSpeechModule.getCapabilitiesAsync();
      setCapabilities(current);
      if (!current.onDeviceRecognitionAvailable) {
        setError("This Android device does not report an available on-device speech recognizer.");
        return;
      }

      setTranscript("");
      setState("listening");
      const result = await OfflineSpeechModule.startListeningAsync(localeTag);
      setTranscript(result.transcript);
      if (sendToAgent && result.transcript.trim()) {
        await handoffTranscript(result.transcript);
      } else {
        if (sendToAgent) setError("I didn't catch any speech. Try again.");
        setState("idle");
      }
    } catch (cause) {
      setState("idle");
      setError(cause instanceof Error ? cause.message : "Offline speech recognition failed.");
    }
  }, [canSpeak, handoffTranscript, localeTag, localAgentReady]);

  const sendToLocalAgent = useCallback(async () => {
    await handoffTranscript(transcript);
  }, [handoffTranscript, transcript]);

  const speak = useCallback(async () => {
    setError(null);
    const text = transcript.trim() || "Offline text to speech is running on this device.";
    try {
      await OfflineSpeechModule.speakAsync(text, localeTag);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Offline speech synthesis failed.");
    }
  }, [localeTag, transcript]);

  return (
    <View style={styles.panel}>
      <Text style={styles.title}>Local speech, on this device</Text>
      <Text style={styles.caption}>
        Speech recognition and synthesis stay on this device. Recognized text is sent through your authenticated Engineering Director workspace to the server-configured local reasoning model. Local mode does not use hosted speech or reasoning inference.
      </Text>
      <View style={styles.capabilities}>
        <Text style={styles.capability}>
          Recognition: {capabilities ? (canRecognize ? "on-device available" : "unavailable") : "checking"}
        </Text>
        <Text style={styles.capability}>
          Speech output: {capabilities ? (canSpeak ? "offline voice available" : "unavailable") : "checking"}
        </Text>
        <Text style={styles.capability}>
          Microphone: {capabilities ? (capabilities.microphonePermissionGranted ? "permission granted" : "permission required") : "checking"}
        </Text>
      </View>
      <Text style={styles.capability}>{localAgentStatus}</Text>
      <Text style={styles.state}>State: {state}</Text>
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityHint="Listens with Android on-device recognition, sends the recognized text through your authenticated workspace to the configured local reasoning model, and speaks the reply with an offline voice."
          disabled={!canRecognize || !localAgentReady || !canSpeak || state !== "idle"}
          onPress={() => void startListening(true)}
          style={[styles.button, (!canRecognize || !localAgentReady || !canSpeak || state !== "idle") && styles.disabled]}
        >
          <Text style={styles.buttonText}>Talk to local agent</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityHint="Uses the Android on-device speech recognizer. Microphone audio is not sent to a speech service."
          disabled={!canRecognize || state !== "idle"}
          onPress={() => void startListening()}
          style={[styles.secondaryButton, (!canRecognize || state !== "idle") && styles.disabled]}
        >
          <Text style={styles.secondaryButtonText}>Start offline dictation</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={state !== "listening" && state !== "processing"}
          onPress={() => OfflineSpeechModule.stopListening()}
          style={[styles.secondaryButton, state !== "listening" && state !== "processing" && styles.disabled]}
        >
          <Text style={styles.secondaryButtonText}>Stop listening</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityHint="Sends only the recognized transcript through your authenticated workspace to the server-configured local reasoning model."
          disabled={!localAgentReady || !canRecognize || !canSpeak || !transcript.trim() || state !== "idle"}
          onPress={() => void sendToLocalAgent()}
          style={[styles.button, (!localAgentReady || !canRecognize || !canSpeak || !transcript.trim() || state !== "idle") && styles.disabled]}
        >
          <Text style={styles.buttonText}>Send transcript to local agent</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={!canSpeak}
          onPress={() => void speak()}
          style={[styles.secondaryButton, !canSpeak && styles.disabled]}
        >
          <Text style={styles.secondaryButtonText}>Speak offline</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => OfflineSpeechModule.stopSpeaking()}
          style={styles.secondaryButton}
        >
          <Text style={styles.secondaryButtonText}>Stop speech</Text>
        </Pressable>
      </View>
      {transcript ? <Text style={styles.transcript}>{transcript}</Text> : null}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <Pressable accessibilityRole="button" onPress={() => void refreshCapabilities()}>
        <Text style={styles.refresh}>Refresh device capabilities</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    gap: 9,
    padding: 14,
    borderWidth: 1,
    borderColor: "#D9E0E9",
    borderRadius: 12,
    backgroundColor: "#F7F9FC",
  },
  title: { color: "#182638", fontSize: 14, fontWeight: "700" },
  caption: { color: "#65758A", fontSize: 12, lineHeight: 17 },
  capabilities: { gap: 3 },
  capability: { color: "#34465C", fontSize: 12 },
  state: { color: "#52657C", fontSize: 12 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  button: {
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: "#183D67",
  },
  buttonText: { color: "#FFFFFF", fontSize: 12, fontWeight: "600" },
  secondaryButton: {
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#B9C6D5",
    backgroundColor: "#FFFFFF",
  },
  secondaryButtonText: { color: "#263A52", fontSize: 12, fontWeight: "600" },
  disabled: { opacity: 0.4 },
  transcript: { color: "#1F3044", fontSize: 13, lineHeight: 19 },
  error: { color: "#A52A2A", fontSize: 12 },
  refresh: { color: "#2B5C8A", fontSize: 12, fontWeight: "600" },
});
