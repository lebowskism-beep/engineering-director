const { withAndroidManifest, withDangerousMod } = require("@expo/config-plugins");
const fs = require("node:fs/promises");
const path = require("node:path");

const mark = `
  <path android:fillColor="#9FE870" android:pathData="M64,20 L105,104 L86,104 L64,57 L42,104 L23,104 Z" />
  <path android:fillColor="#0B0D11" android:pathData="M49,76 L79,76 L88,94 L40,94 Z" />
  <path android:fillColor="#9FE870" android:strokeColor="#9FE870" android:strokeWidth="5" android:strokeLineCap="round" android:pathData="M52,87 L76,87" />
  <path android:fillColor="#D2FFB7" android:pathData="M98,22 A7,7 0,1 0,98 36 A7,7 0,1 0,98 22" />
`;

function vectorIcon(background) {
  return `<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="128dp" android:height="128dp" android:viewportWidth="128" android:viewportHeight="128">
    <path android:fillColor="#0B0D11" android:pathData="${background}" />
    ${mark}
  </vector>`;
}

module.exports = function withAutoDevIcon(config) {
  config = withAndroidManifest(config, (modConfig) => {
    const application = modConfig.modResults.manifest.application?.[0];
    if (application) {
      application.$["android:icon"] = "@mipmap/ic_launcher";
      application.$["android:roundIcon"] = "@mipmap/ic_launcher_round";
    }
    return modConfig;
  });
  return withDangerousMod(config, ["android", async (modConfig) => {
    const resources = path.join(modConfig.modRequest.platformProjectRoot, "app", "src", "main", "res");
    const adaptive = path.join(resources, "mipmap-anydpi-v26");
    const legacy = path.join(resources, "mipmap-anydpi");
    const drawable = path.join(resources, "drawable");
    const values = path.join(resources, "values");
    await Promise.all([
      fs.mkdir(adaptive, { recursive: true }),
      fs.mkdir(legacy, { recursive: true }),
      fs.mkdir(drawable, { recursive: true }),
      fs.mkdir(values, { recursive: true }),
    ]);

    // Adaptive icons are used on Android 8+; anydpi vector fallbacks replace
    // Expo's default density-specific robot icons on older supported Android.
    const foreground = `<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="128dp" android:height="128dp" android:viewportWidth="128" android:viewportHeight="128">
      <group android:scaleX="0.78" android:scaleY="0.78" android:pivotX="64" android:pivotY="64">
        ${mark}
      </group>
    </vector>`;
    const adaptiveIcon = `<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
      <background android:drawable="@color/autodev_icon_background" />
      <foreground android:drawable="@drawable/autodev_icon_foreground" />
    </adaptive-icon>`;
    const squareBackground = "M28,0 H100 A28,28 0,0 1,128 28 V100 A28,28 0,0 1,100 128 H28 A28,28 0,0 1,0 100 V28 A28,28 0,0 1,28 0 Z";
    const roundBackground = "M64,0 A64,64 0,1 0,64 128 A64,64 0,1 0,64 0 Z";

    await Promise.all([
      fs.writeFile(path.join(drawable, "autodev_icon_foreground.xml"), foreground),
      fs.writeFile(path.join(adaptive, "ic_launcher.xml"), adaptiveIcon),
      fs.writeFile(path.join(adaptive, "ic_launcher_round.xml"), adaptiveIcon),
      fs.writeFile(path.join(legacy, "ic_launcher.xml"), vectorIcon(squareBackground)),
      fs.writeFile(path.join(legacy, "ic_launcher_round.xml"), vectorIcon(roundBackground)),
      fs.writeFile(path.join(values, "autodev_icon.xml"), '<resources><color name="autodev_icon_background">#0B0D11</color></resources>'),
    ]);
    return modConfig;
  }]);
};
