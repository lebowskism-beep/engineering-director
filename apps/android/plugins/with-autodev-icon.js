const { withAndroidManifest, withDangerousMod } = require("@expo/config-plugins");
const fs = require("node:fs/promises");
const path = require("node:path");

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
    const drawable = path.join(resources, "drawable");
    const values = path.join(resources, "values");
    await Promise.all([
      fs.mkdir(adaptive, { recursive: true }),
      fs.mkdir(drawable, { recursive: true }),
      fs.mkdir(values, { recursive: true }),
    ]);
    const foreground = `<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
      <path android:fillColor="#9FE870" android:pathData="M54,16 L94,96 L76,96 L54,52 L32,96 L14,96 Z" />
      <path android:fillColor="#0B0D11" android:pathData="M43,69 L65,69 L74,87 L34,87 Z" />
      <path android:fillColor="#D2FFB7" android:pathData="M82,20 A6,6 0,1 0,94 20 A6,6 0,1 0,82 20" />
    </vector>`;
    const icon = `<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
      <background android:drawable="@color/autodev_icon_background" />
      <foreground android:drawable="@drawable/autodev_icon_foreground" />
    </adaptive-icon>`;
    await Promise.all([
      fs.writeFile(path.join(drawable, "autodev_icon_foreground.xml"), foreground),
      fs.writeFile(path.join(adaptive, "ic_launcher.xml"), icon),
      fs.writeFile(path.join(adaptive, "ic_launcher_round.xml"), icon),
      fs.writeFile(path.join(values, "autodev_icon.xml"), '<resources><color name="autodev_icon_background">#0B0D11</color></resources>'),
    ]);
    return modConfig;
  }]);
};
