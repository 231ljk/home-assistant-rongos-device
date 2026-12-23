const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ctl', {
  overview: () => ipcRenderer.invoke('control:overview'),
  states: () => ipcRenderer.invoke('control:states'),
  services: () => ipcRenderer.invoke('control:services'),
  shortcuts: () => ipcRenderer.invoke('control:shortcuts'),
  registry: () => ipcRenderer.invoke('control:registry'),
  history: (entityId, hours) => ipcRenderer.invoke('control:history', { entityId, hours }),
  template: (template) => ipcRenderer.invoke('control:template', { template }),
  call: (domain, service, data) => ipcRenderer.invoke('control:call', { domain, service, data }),
  openPanel: () => ipcRenderer.invoke('control:open-panel'),
  close: () => ipcRenderer.invoke('control:close'),
});
