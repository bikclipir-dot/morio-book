import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Packages the existing Python offline translation engine into a standalone
// Windows executable that Tauri bundles as a resource. The user's computer
// never needs Python installed; this script itself runs on a Windows builder.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const helperDir = path.join(root, "src-tauri", "resources", "offline-translate");
const outputExe = path.join(helperDir, "offline-translate-helper.exe");
const workDir = path.join(helperDir, "build");
const python = process.env.PYTHON || "python";
const venvDir = path.join(helperDir, ".venv");
const bundledPython = path.join(venvDir, "Scripts", "python.exe");

if (process.platform !== "win32") {
  throw new Error(
    "The bundled offline translator is built for Windows desktop releases. Run `npm run build:offline-translate` on Windows (or a Windows CI runner).",
  );
}

function run(args, executable = python) {
  const result = spawnSync(executable, args, { cwd: root, stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Python command failed with exit code ${result.status}`);
}

rmSync(workDir, { recursive: true, force: true });
mkdirSync(workDir, { recursive: true });
if (!existsSync(bundledPython)) {
  run(["-m", "venv", venvDir]);
}
run(["-m", "pip", "install", "--upgrade", "pip"], bundledPython);
run(["-m", "pip", "install", "-r", path.join(helperDir, "requirements.txt")], bundledPython);
run(
  [
    "-m",
    "PyInstaller",
    "--noconfirm",
    "--clean",
    "--onefile",
    "--name",
    "offline-translate-helper",
    "--distpath",
    workDir,
    "--workpath",
    path.join(workDir, "pyinstaller"),
    "--specpath",
    workDir,
    "--collect-all",
    "onnxruntime",
    path.join(helperDir, "helper.py"),
  ],
  bundledPython,
);
copyFileSync(path.join(workDir, "offline-translate-helper.exe"), outputExe);
rmSync(workDir, { recursive: true, force: true });
console.log(`Packaged offline translator -> ${path.relative(root, outputExe)}`);
