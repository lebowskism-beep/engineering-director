import type {
  OfflineSpeechCapabilities,
  OfflineSpeechResult,
} from "./OfflineSpeechModule.types";

const unsupported = (): never => {
  throw new Error("Offline native speech is available only in the Android application.");
};

export default {
  getCapabilitiesAsync: async (): Promise<OfflineSpeechCapabilities> => ({
    platform: "unsupported",
    apiLevel: 0,
    microphonePermissionGranted: false,
    onDeviceRecognitionAvailable: false,
    localTextToSpeechAvailable: false,
  }),
  startListeningAsync: async (): Promise<OfflineSpeechResult> => unsupported(),
  stopListening: unsupported,
  cancelListening: unsupported,
  speakAsync: async (): Promise<void> => unsupported(),
  stopSpeaking: unsupported,
  addListener: () => ({ remove: () => undefined }),
};
