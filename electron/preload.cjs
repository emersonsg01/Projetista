// Ponte segura entre a interface web e o app desktop.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('projetista', {
  desktop: true,
  showFile: (f) => ipcRenderer.invoke('show-file', f),
  openExternal: (f) => ipcRenderer.invoke('open-external', f),
  gpuInfo: () => ipcRenderer.invoke('gpu-info'),
  onMenu: (fn) => ipcRenderer.on('menu', (_e, m) => fn(m)),
  pickFile: (opts) => ipcRenderer.invoke('pick-file', opts),
  // caminho real de um arquivo arrastado para a janela (para importar sem copiar)
  pathForFile: (file) => { try { return webUtils.getPathForFile(file) || null; } catch { return null; } },
  saveFile: (opts) => ipcRenderer.invoke('save-file', opts),
  pickFolder: (opts) => ipcRenderer.invoke('pick-folder', opts),
  homeDir: () => ipcRenderer.invoke('home-dir'),
  setTitleBar: (theme) => ipcRenderer.invoke('title-bar', theme),
});
