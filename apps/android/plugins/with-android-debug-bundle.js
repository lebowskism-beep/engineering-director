const { withAppBuildGradle } = require("@expo/config-plugins");

module.exports = function withAndroidDebugBundle(config) {
  return withAppBuildGradle(config, (config) => {
    if (config.modResults.language !== "groovy") {
      throw new Error("The Android debug-bundle config plugin requires Groovy app/build.gradle.");
    }

    let contents = config.modResults.contents;
    if (/^\s*debuggableVariants\s*=/m.test(contents)) {
      contents = contents.replace(
        /^(\s*debuggableVariants\s*=).*$/m,
        "$1 []",
      );
    } else {
      if (!/^react\s*\{/m.test(contents)) {
        throw new Error("Could not find the React Native Gradle plugin react block.");
      }
      contents = contents.replace(
        /^react\s*\{/m,
        (block) => `${block}\n    // Embed the Metro bundle so the debug APK runs without a Metro server.\n    debuggableVariants = []`,
      );
    }

    config.modResults.contents = contents;
    return config;
  });
};
