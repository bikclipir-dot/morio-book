import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const helperDir = path.join(root, "electron", "offline-translate");
const distDir = path.join(helperDir, "dist");
const workDir = path.join(helperDir, "build");
const python = process.env.PYTHON || "python";
const bundledPython = path.join(helperDir, ".venv", "Scripts", "python.exe");

if (process.platform !== "win32") {
  throw new Error("The bundled offline translator is built for Windows desktop releases. Run the desktop packaging step on Windows.");
}

function run(args, executable = python) {
  const result = spawnSync(executable, args, { cwd: root, stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Python command failed with exit code ${result.status}`);
}

rmSync(distDir, { recursive: true, force: true });
rmSync(workDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });
run(["-m", "venv", path.join(helperDir, ".venv")]);
run(["-m", "pip", "install", "-r", path.join(helperDir, "requirements.txt")], bundledPython);
run([
  "-m", "PyInstaller",
  "--noconfirm",
  "--clean",
  "--onefile",
  "--name", "offline-translate-helper",
  "--distpath", distDir,
  "--workpath", workDir,
  "--specpath", helperDir,
  "--collect-all", "easyocr",
  "--collect-all", "torch",
  "--collect-all", "torchvision",
  "--collect-all", "onnxruntime",
  "--collect-all", "piper_tts",
  "--collect-all", "PIL",
  path.join(helperDir, "helper.py"),
], bundledPython);
