const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('rongos', {
  login: (payload) => ipcRenderer.invoke('rongos:login', payload),
  quit: () => ipcRenderer.invoke('rongos:quit'),
  defaults: () => ipcRenderer.invoke('rongos:defaults'),
  scan: (opts) => ipcRenderer.invoke('discovery:scan', opts || {}),
  probe: (target) => ipcRenderer.invoke('discovery:probe', target),
  onScanProgress: (cb) => {
    const handler = (_e, p) => cb(p);
    ipcRenderer.on('discovery:progress', handler);
    return () => ipcRenderer.removeListener('discovery:progress', handler);
  },
});
