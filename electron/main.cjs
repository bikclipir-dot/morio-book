const { app, BrowserWindow, ipcMain, shell } = require("electron");
const { spawn } = require("node:child_process");
const readline = require("node:readline");
const path = require("node:path");
const { startServer } = require("./server.cjs");
const fs = require("node:fs");

app.commandLine.appendSwitch("enable-features", "CSSBackdropFilter");

let localServer;
let offlineHelper = null;
let offlineRequestId = 0;
const offlineRequests = new Map();

function startOfflineHelper() {
  if (offlineHelper) return offlineHelper;
  const modelsDir = path.join(app.getPath("userData"), "offline-translation", "models");
  fs.mkdirSync(modelsDir, { recursive: true });
  const packagedHelper = path.join(process.resourcesPath, "offline-translate", "offline-translate-helper.exe");
  let command;
  let args;
  if (app.isPackaged) {
    if (!fs.existsSync(packagedHelper)) throw new Error("Offline translator is not installed.");
    command = packagedHelper;
    args = ["--models", modelsDir];
  } else if (fs.existsSync(path.join(__dirname, "offline-translate", "dist", "offline-translate-helper.exe"))) {
    command = path.join(__dirname, "offline-translate", "dist", "offline-translate-helper.exe");
    args = ["--models", modelsDir];
  } else {
    command = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
    args = [path.join(__dirname, "offline-translate", "helper.py"), "--models", modelsDir];
  }
  const child = spawn(command, args, {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: { ...process.env, PYTHONIOENCODING: "utf-8" },
  });
  child.stdout.setEncoding("utf8");
  const lines = readline.createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.event === "progress") {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send("translation:offline-progress", {
          language: message.language,
          downloaded: message.downloaded,
          total: message.total,
        });
      }
      return;
    }
    const pending = offlineRequests.get(message.id);
    if (!pending) return;
    offlineRequests.delete(message.id);
    if (message.error) pending.reject(new Error(String(message.error.message || "Offline translation failed.")));
    else pending.resolve(message.result);
  });
  child.stderr.on("data", (chunk) => console.error("Offline translation helper:", String(chunk).trim()));
  child.on("error", (error) => {
    offlineHelper = null;
    for (const [id, pending] of offlineRequests) {
      offlineRequests.delete(id);
      pending.reject(error);
    }
  });
  child.on("exit", (code) => {
    if (offlineHelper === child) offlineHelper = null;
    const error = new Error(code === 0 ? "Offline translator stopped." : "Offline translator failed to start.");
    for (const [id, pending] of offlineRequests) {
      offlineRequests.delete(id);
      pending.reject(error);
    }
  });
  offlineHelper = child;
  return child;
}

function requestOfflineTranslator(method, params = {}) {
  const child = startOfflineHelper();
  const id = ++offlineRequestId;
  return new Promise((resolve, reject) => {
    offlineRequests.set(id, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ id, method, params })}\n`, "utf8", (error) => {
      if (!error) return;
      offlineRequests.delete(id);
      reject(error);
    });
  });
}

function isLanguageCode(value) {
  return typeof value === "string" && /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(value);
}

ipcMain.handle("translation:offline-languages", () => requestOfflineTranslator("languages"));
ipcMain.handle("speech:piper-voices", () => requestOfflineTranslator("piper-voices"));
ipcMain.handle("speech:piper-download", (_event, voiceId) => {
  if (typeof voiceId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(voiceId)) throw new Error("Invalid voice selection.");
  return requestOfflineTranslator("piper-download", { voiceId });
});
ipcMain.handle("translation:offline-download", (_event, language) => {
  if (!isLanguageCode(language)) throw new Error("Invalid language.");
  return requestOfflineTranslator("download", { language });
});
ipcMain.handle("translation:offline-translate", (_event, input) => {
  if (!input || typeof input.text !== "string" || input.text.trim().length === 0 || input.text.length > 12000) {
    throw new Error("Invalid text.");
  }
  if (!isLanguageCode(input.sourceLang) || !isLanguageCode(input.targetLang)) {
    throw new Error("Invalid source or target language.");
  }
  return requestOfflineTranslator("translate", {
    text: input.text,
    sourceLang: input.sourceLang,
    targetLang: input.targetLang,
  });
});

ipcMain.handle("speech:synthesize", (_event, input) => {
  if (!input || typeof input.text !== "string" || !input.text.trim() || input.text.length > 12_000) {
    throw new Error("Speech text must be 1–12000 characters.");
  }
  if (!isLanguageCode(input.language)) {
    throw new Error("Invalid voice language.");
  }
  if (input.voiceId !== undefined && (typeof input.voiceId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(input.voiceId))) {
    throw new Error("Invalid voice selection.");
  }
  if (!Number.isFinite(input.speed) || input.speed < 0.5 || input.speed > 2) {
    throw new Error("Invalid speech rate.");
  }
  return requestOfflineTranslator("speech-synthesize", {
    text: input.text,
    language: input.language.slice(0, 2).toLowerCase(),
    voiceId: input.voiceId,
    speed: input.speed,
  });
});

ipcMain.handle("window:minimize", (event) => {
  BrowserWindow.fromWebContents(event.sender)?.minimize();
});

ipcMain.handle("window:toggle-maximize", (event) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (window?.isMaximized()) window.unmaximize();
  else window?.maximize();
});

ipcMain.handle("window:close", (event) => {
  BrowserWindow.fromWebContents(event.sender)?.close();
});

const startUrl = process.env.ELECTRON_START_URL || "http://localhost:8080";

async function loadApplication(window) {
  if (app.isPackaged) {
    const root = path.join(process.resourcesPath, "app.asar");
    localServer = await startServer(root);
    await window.loadURL(`http://127.0.0.1:${localServer.port}/`);
    window.webContents.insertCSS(`
      .glass-panel, .translation-actions, .language-options {
        -webkit-backdrop-filter: blur(24px) saturate(160%) !important;
        backdrop-filter: blur(24px) saturate(160%) !important;
      }
    `);
  } else {
    await window.loadURL(startUrl);
  }
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: "#071522",
    show: false,
    autoHideMenuBar: true,
    maximizable: true,
    titleBarStyle: "hidden",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  window.setMenuBarVisibility(false);
  window.removeMenu();
  window.once("ready-to-show", () => window.show());
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(startUrl)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });
  void loadApplication(window).catch((error) => {
    console.error("Failed to load Morio Book:", error);
    void window.loadURL(`data:text/plain,${encodeURIComponent(String(error))}`);
  });
}

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("before-quit", () => {
  offlineHelper?.kill();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
