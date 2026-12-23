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

export function OfflineSpeechControls() {
  const localeTag = Intl.DateTimeFormat().resolvedOptions().locale || "en-US";
  const [capabilities, setCapabilities] = useState<OfflineSpeechCapabilities | null>(null);
  const [transcript, setTranscript] = useState("");
  const [state, setState] = useState("checking");
  const [error, setError] = useState<string | null>(null);

  const refreshCapabilities = useCallback(async () => {
    try {
      const next = await OfflineSpeechModule.getCapabilitiesAsync();
      setCapabilities(next);
      setState("idle");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not inspect offline speech capabilities.");
      setState("unavailable");
    }
  }, []);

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

  const startListening = useCallback(async () => {
    setError(null);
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
      setState("idle");
    } catch (cause) {
      setState("idle");
      setError(cause instanceof Error ? cause.message : "Offline speech recognition failed.");
    }
  }, [localeTag]);

  const speak = useCallback(async () => {
    setError(null);
    const text = transcript.trim() || "Offline text to speech is running on this device.";
    try {
      await OfflineSpeechModule.speakAsync(text, localeTag);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Offline speech synthesis failed.");
    }
  }, [localeTag, transcript]);

  const canRecognize = capabilities?.onDeviceRecognitionAvailable === true;
  const canSpeak = capabilities?.localTextToSpeechAvailable === true;

  return (
    <View style={styles.panel}>
      <Text style={styles.title}>Local speech, on this device</Text>
      <Text style={styles.caption}>
        This test panel uses Android on-device recognition and installed offline TTS voices. It does not call a hosted voice provider. Agent reasoning is a separate server-side setting.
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
      <Text style={styles.state}>State: {state}</Text>
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          disabled={!canRecognize || state === "listening" || state === "processing"}
          onPress={() => void startListening()}
          style={[styles.button, (!canRecognize || state === "listening" || state === "processing") && styles.disabled]}
        >
          <Text style={styles.buttonText}>Start offline dictation</Text>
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
