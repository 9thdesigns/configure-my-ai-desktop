// The island window's bridge (src/island-window.js). Like the dock's, the
// page is a local file with no network and no cookies; this is all it can
// do. Main checks every message comes from the island page in the island
// window and validates every argument again.

const { contextBridge, ipcRenderer } = require('electron')

const listen = (channel) => (fn) => {
  if (typeof fn !== 'function') return
  ipcRenderer.on(channel, (_event, payload) => fn(payload))
}

contextBridge.exposeInMainWorld('cmaIsland', {
  onView: listen('cma-island:view'),
  onLayout: listen('cma-island:layout'),
  onAvatarCss: listen('cma-island:avatar-css'),
  onAmbient: listen('cma-island:ambient'),
  onChatCss: listen('cma-island:chat-css'),
  onComposer: listen('cma-island:composer'),
  ready: () => ipcRenderer.send('cma-island:ready'),
  drag: (phase, screenX, screenY) => ipcRenderer.send('cma-island:drag', { phase, screenX, screenY }),
  reportHeight: (height) => ipcRenderer.send('cma-island:height', height),
  reportHitRects: (rects) => ipcRenderer.send('cma-island:hit-rects', rects),
  move: (input) => ipcRenderer.send('cma-island:move', input),
  hover: (inside) => ipcRenderer.send('cma-island:hover', inside === true),
  haptic: (kind, element) => ipcRenderer.send('cma-island:haptic', { kind: String(kind), element: String(element) }),
  activate: () => ipcRenderer.send('cma-island:activate'),
  compose: () => ipcRenderer.send('cma-island:compose'),
  send: (text) => ipcRenderer.invoke('cma-island:send', typeof text === 'string' ? text : ''),
  // "New session" under the chat: the next send starts a new Manager thread.
  resetSession: () => ipcRenderer.send('cma-island:reset'),
  action: (id) => ipcRenderer.invoke('cma-island:action', typeof id === 'string' ? id : ''),
  stopRecording: () => ipcRenderer.send('cma-island:stop-recording'),
  attachment: (op, what) => ipcRenderer.send('cma-island:attachment', { op: String(op), what: String(what) }),
  collapse: () => ipcRenderer.send('cma-island:collapse'),
  openInApp: (botId) => ipcRenderer.send('cma-island:open-in-app', botId),
  openApp: () => ipcRenderer.send('cma-island:open-app'),
  // A row in the composer's Tasks list, by id only (main looks up the url).
  openTask: (id) => ipcRenderer.send('cma-island:open-task', typeof id === 'string' ? id : ''),
  answer: (payload) => ipcRenderer.invoke('cma-island:answer', payload),
  decide: (payload) => ipcRenderer.invoke('cma-island:decide', payload),
})
