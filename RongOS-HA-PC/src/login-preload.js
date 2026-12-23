const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('rongos', {
  login: (payload) => ipcRenderer.invoke('rongos:login', payload),
  quit: () => ipcRenderer.invoke('rongos:quit'),
});
