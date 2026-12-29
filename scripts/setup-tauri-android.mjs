import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// After `npm run tauri:android:init` generates `src-tauri/gen/android`, this
// script installs the MorioAndroidPlugin (ML Kit translation, system bars,
// back button) into the generated app module and adds the ML Kit dependencies.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const generated = path.join(root, "src-tauri", "gen", "android");
const pluginSource = path.join(root, "src-tauri", "android", "MorioAndroidPlugin.kt");

if (!existsSync(generated)) {
  throw new Error(
    "src-tauri/gen/android does not exist yet. Run `npm run tauri:android:init` first (requires Android Studio/SDK + NDK), then re-run this script.",
  );
}

const packageDir = path.join(generated, "app", "src", "main", "java", "com", "morio", "book");
mkdirSync(packageDir, { recursive: true });
copyFileSync(pluginSource, path.join(packageDir, "MorioAndroidPlugin.kt"));
console.log("Installed MorioAndroidPlugin.kt");

const gradleCandidates = [
  path.join(generated, "app", "build.gradle.kts"),
  path.join(generated, "app", "build.gradle"),
];
const gradleFile = gradleCandidates.find((candidate) => existsSync(candidate));
if (!gradleFile) {
  console.warn("Could not find app/build.gradle(.kts); add the ML Kit dependencies manually (see docs/architecture.md).");
} else {
  const source = readFileSync(gradleFile, "utf8");
  const dependencies = [
    'implementation("com.google.mlkit:translate:17.0.3")',
    'implementation("com.google.mlkit:language-id:17.0.6")',
  ];
  const missing = dependencies.filter((line) => !source.includes(line));
  if (!missing.length) {
    console.log("ML Kit dependencies already present");
  } else {
    const syntax = gradleFile.endsWith(".kts") ? missing.map((line) => `    ${line}`) : missing.map((line) => `    ${line.replace(/implementation\("(.+)"\)/, "implementation '$1'")}`);
    const closing = source.lastIndexOf("}");
    if (closing < 0) {
      throw new Error("Could not find the dependencies block in the generated Gradle file.");
    }
    const updated = `${source.slice(0, closing)}${syntax.join("\n")}\n${source.slice(closing)}`;
    writeFileSync(gradleFile, updated, "utf8");
    console.log(`Added ML Kit dependencies to ${path.relative(root, gradleFile)}`);
  }
}

console.log("Next: `npm run tauri:android:dev` (device/emulator) or `npm run tauri:android:build` (APK).");
