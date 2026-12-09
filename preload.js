const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  state: () => ipcRenderer.invoke('state'),
  control: (action, arg) => ipcRenderer.invoke('control', action, arg),
  queue: () => ipcRenderer.invoke('queue'),
  cover: (url) => ipcRenderer.invoke('cover', url),
  lyrics: (info) => ipcRenderer.invoke('lyrics', info),
  resize: (w, h) => ipcRenderer.invoke('resize', w, h),
  dragStart: () => ipcRenderer.invoke('drag-start'),
  dragTo: (x, y) => ipcRenderer.send('drag-to', x, y),
  dragEnd: () => ipcRenderer.send('drag-end'),
  close: () => ipcRenderer.send('close'),
});
