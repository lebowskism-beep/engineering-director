const { withAndroidManifest } = require("@expo/config-plugins");

const VOICE_ENABLED = process.env.EXPO_PUBLIC_ENABLE_VOICE === "true";
const PERMISSIONS = [
  "android.permission.CAMERA",
  "android.permission.RECORD_AUDIO",
];

/**
 * WebRTC's Expo plugin adds camera and microphone permissions by default.
 * The lean Android build disables voice, so remove those permissions from the
 * merged manifest unless voice is explicitly enabled for a dedicated build.
 */
module.exports = function withAndroidVoicePermissionGate(config) {
  if (VOICE_ENABLED) return config;

  return withAndroidManifest(config, (config) => {
    const manifest = config.modResults.manifest;
    manifest.$ ??= {};
    manifest.$["xmlns:tools"] = "http://schemas.android.com/tools";

    const existing = manifest["uses-permission"] ?? [];
    manifest["uses-permission"] = existing.filter(
      (permission) => !PERMISSIONS.includes(permission.$?.["android:name"]),
    );

    for (const permission of PERMISSIONS) {
      manifest["uses-permission"].push({
        $: {
          "android:name": permission,
          "tools:node": "remove",
        },
      });
    }

    return config;
  });
};
