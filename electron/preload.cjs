const { contextBridge, ipcRenderer } = require("electron");

const electronAPI = {
  minimize: () => ipcRenderer.invoke("window:minimize"),
  maximize: () => ipcRenderer.invoke("window:toggle-maximize"),
  close: () => ipcRenderer.invoke("window:close"),
  recognizeText: (imageDataUrl, pageWidth, pageHeight) => ipcRenderer.invoke("ocr:recognize", imageDataUrl, pageWidth, pageHeight),
  getSpeechLanguages: () => ipcRenderer.invoke("speech:languages"),
  downloadSpeechModel: (language) => ipcRenderer.invoke("speech:download", language),
  synthesizeSpeech: (input) => ipcRenderer.invoke("speech:synthesize", input),
  onSpeechDownloadProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("speech:download-progress", listener);
    return () => ipcRenderer.removeListener("speech:download-progress", listener);
  },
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
