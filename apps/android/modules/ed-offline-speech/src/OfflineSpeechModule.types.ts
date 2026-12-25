export type OfflineSpeechCapabilities = {
  platform: "android" | "unsupported";
  apiLevel: number;
  microphonePermissionGranted: boolean;
  onDeviceRecognitionAvailable: boolean;
  localTextToSpeechAvailable: boolean;
};

export type OfflineSpeechResult = {
  transcript: string;
};

export type OfflineSpeechModuleEvents = {
  onPartialResult: (event: { transcript: string; isFinal: boolean }) => void;
  onSpeechState: (event: { state: "idle" | "listening" | "processing" }) => void;
};
