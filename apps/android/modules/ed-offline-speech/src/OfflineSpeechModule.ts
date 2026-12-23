import { NativeModule, requireNativeModule } from "expo";

import type {
  OfflineSpeechCapabilities,
  OfflineSpeechModuleEvents,
  OfflineSpeechResult,
} from "./OfflineSpeechModule.types";

declare class OfflineSpeechModule extends NativeModule<OfflineSpeechModuleEvents> {
  getCapabilitiesAsync(): Promise<OfflineSpeechCapabilities>;
  startListeningAsync(localeTag?: string): Promise<OfflineSpeechResult>;
  stopListening(): void;
  cancelListening(): void;
  speakAsync(text: string, localeTag?: string): Promise<void>;
  stopSpeaking(): void;
}

export default requireNativeModule<OfflineSpeechModule>("OfflineSpeechModule");
