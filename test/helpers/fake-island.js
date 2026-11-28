'use strict'

// A fake Electron (windows, displays) and fake IPC for driving the island
// controller (src/island-window.js) in node:test without Electron.

const { EventEmitter } = require('node:events')
const I = require('../../src/island-window')

const display = (id, x = 0, over = {}) => ({
  id,
  internal: id === 1,
  bounds: { x, y: 0, width: 1440, height: 900 },
  workArea: { x, y: 25, width: 1440, height: 875 },
  scaleFactor: 2,
  ...over,
})

function fakeElectron ({ displays = [display(1)] } = {}) {
  const windows = []
  let all = displays
  class BrowserWindow extends EventEmitter {
    constructor (options) {
      super()
      this.destroyed = false
      this.visible = false
      this.bounds = { x: 0, y: 0, width: options.width, height: options.height }
      this.sent = []
      this.webContents = Object.assign(new EventEmitter(), { send: (c, p) => this.sent.push([c, p]), setWindowOpenHandler () {}, getURL: () => I.HTML_URL })
      windows.push(this)
    }

    setAlwaysOnTop () {}
    setVisibleOnAllWorkspaces () {}
    loadFile () { setImmediate(() => this.emit('ready-to-show')) }
    isDestroyed () { return this.destroyed }
    isVisible () { return this.visible }
    showInactive () { this.visible = true }
    show () { this.visible = true }
    hide () { this.visible = false }
    setBounds (b) { this.bounds = b }
    getBounds () { return { ...this.bounds } }
    setIgnoreMouseEvents () {}
    setFocusable () {}
    focus () {}
    blur () {}
    destroy () { this.destroyed = true; this.emit('closed') }
  }
  const screen = Object.assign(new EventEmitter(), {
    getAllDisplays: () => all,
    getPrimaryDisplay: () => all[0],
    getCursorScreenPoint: () => ({ x: -1, y: -1 }),
    getDisplayNearestPoint: (p) => all.find((d) => p.x >= d.bounds.x && p.x < d.bounds.x + d.bounds.width) || all[0],
  })
  let cursor = { x: -1, y: -1 }
  screen.getCursorScreenPoint = () => cursor
  const globalShortcut = { registered: new Map(), register (acc, fn) { this.registered.set(acc, fn); return true }, unregister (acc) { this.registered.delete(acc) } }
  const session = { fromPartition: () => ({ setPermissionRequestHandler () {}, setPermissionCheckHandler () {} }) }
  return {
    BrowserWindow,
    screen,
    session,
    globalShortcut,
    windows,
    setCursor (point) { cursor = point },
    live: () => windows.filter((w) => !w.destroyed),
    // Plug or unplug a display, as the OS tells us.
    setDisplays (next, event = 'display-metrics-changed') { all = next; screen.emit(event, {}, next.at(-1)) },
  }
}

function fakeIpc () {
  const handlers = {}
  return {
    on: (ch, fn) => { handlers[ch] = fn },
    handle: (ch, fn) => { handlers[ch] = fn },
    emit (ch, win, payload) { return handlers[ch]({ sender: win.webContents, senderFrame: { url: I.HTML_URL } }, payload) },
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

module.exports = { display, fakeElectron, fakeIpc, tick }
