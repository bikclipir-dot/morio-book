const { contextBridge, ipcRenderer } = require("electron");

const electronAPI = {
  minimize: () => ipcRenderer.invoke("window:minimize"),
  maximize: () => ipcRenderer.invoke("window:toggle-maximize"),
  close: () => ipcRenderer.invoke("window:close"),
  synthesizeSpeech: (input) => ipcRenderer.invoke("speech:synthesize", input),
  getPiperLanguages: () => ipcRenderer.invoke("speech:piper-languages"),
  downloadPiperLanguage: (language) => ipcRenderer.invoke("speech:piper-download", language),
  getOfflineLanguages: () => ipcRenderer.invoke("translation:offline-languages"),
  downloadOfflineLanguage: (language) => ipcRenderer.invoke("translation:offline-download", language),
  translateOffline: (input) => ipcRenderer.invoke("translation:offline-translate", input),
  onOfflineDownloadProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("translation:offline-progress", listener);
    return () => ipcRenderer.removeListener("translation:offline-progress", listener);
  },
};

contextBridge.exposeInMainWorld("electronAPI", electronAPI);
contextBridge.exposeInMainWorld("morioDesktop", {
  platform: process.platform,
  isDesktop: true,
  windowControls: {
    minimize: electronAPI.minimize,
    toggleMaximize: electronAPI.maximize,
    close: electronAPI.close,
  },
});
