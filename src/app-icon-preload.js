// The app-icon window's bridge (src/app-icon.js): receive the face, say when
// it is drawn. Nothing else.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('cmaIcon', {
  onPaint: (fn) => { if (typeof fn === 'function') ipcRenderer.on('cma-icon:paint', (_event, payload) => fn(payload)) },
  ready: () => ipcRenderer.send('cma-icon:ready'),
})
