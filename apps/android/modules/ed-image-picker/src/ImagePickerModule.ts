import { NativeModule, requireNativeModule } from "expo";

export type PickedScreenshot = {
  uri: string;
  name: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  base64: string;
  byteLength: number;
};

declare class EngineeringDirectorImagePicker extends NativeModule {
  pickImagesAsync(): Promise<PickedScreenshot[]>;
}

export default requireNativeModule<EngineeringDirectorImagePicker>(
  "EngineeringDirectorImagePicker",
);