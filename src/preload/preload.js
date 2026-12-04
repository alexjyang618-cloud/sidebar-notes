/* The only API the page gets: a narrow, typed bridge to the main process. */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('notesBridge', {
  init: () => ipcRenderer.invoke('init'),
  saveNotes: (notes) => ipcRenderer.invoke('notes:save', notes),
  setInteractive: (on) => ipcRenderer.send('win:interactive', !!on),
  setMode: (mode, edge) => ipcRenderer.send('win:mode', { mode: String(mode), edge: String(edge) }),
  dock: (edge, frac) => ipcRenderer.send('dock', { edge: String(edge), frac: Number(frac) }),
  dragging: (on) => ipcRenderer.send('drag', !!on),
  copyText: (text) => ipcRenderer.send('clipboard', String(text)),
  panelOpened: () => ipcRenderer.send('panel:opened'),
  panelClosed: (opts) => ipcRenderer.send('panel:closed', { blur: !!(opts && opts.blur) }),
  flushed: () => ipcRenderer.send('flushed'),
  ready: () => ipcRenderer.send('renderer:ready'),
  focusWindow: () => ipcRenderer.send('win:focus'),
  onEvent: (callback) => {
    ipcRenderer.on('evt', (_event, message) => callback(message));
  }
});
