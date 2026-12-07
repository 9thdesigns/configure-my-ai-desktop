// The island works where you are. On macOS it is a non-activating panel:
// clicking into it — to open the composer, read a card, answer — must not
// make the app frontmost, because macOS then switches to the Space the main
// window is on. Only the island's "Open … in app" controls bring the app
// forward (openApp / openBot). Against a fake Electron, as island-composer.

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fixture = require('./fixtures/widget.json')
const { widgetStateFrom } = require('../src/widget-state')
const { createPrefs } = require('../src/prefs')
const I = require('../src/island-window')

const display = { id: 1, bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea: { x: 0, y: 37, width: 1512, height: 945 } }

function fakeElectron () {
  const windows = []
  const cursor = { x: -1, y: -1 }
  class BrowserWindow extends EventEmitter {
    constructor (options) {
      super()
      this.options = options
      this.visible = false
      this.bounds = { x: 0, y: 0, width: options.width, height: options.height }
      this.sent = []
      this.focusable = false
      this.key = false // what macOS says: is this the key window?
      this.focusCalls = 0
      this.blurs = 0
      this.webContents = Object.assign(new EventEmitter(), {
        send: (channel, payload) => this.sent.push([channel, payload]),
        setWindowOpenHandler () {},
        getURL: () => I.HTML_URL,
      })
      windows.push(this)
    }

    setAlwaysOnTop () {}
    setVisibleOnAllWorkspaces () {}
    loadFile () { setImmediate(() => this.emit('ready-to-show')) }
    isDestroyed () { return false }
    isVisible () { return this.visible }
    showInactive () { this.visible = true }
    hide () { this.visible = false }
    setBounds (b) { this.bounds = b }
    getBounds () { return { ...this.bounds } }
    setIgnoreMouseEvents () {}
    setFocusable (on) { this.focusable = on }
    isFocused () { return this.key }
    focus () { this.focusCalls++; this.key = true }
    blur () { this.blurs++; this.key = false }
    destroy () { this.emit('closed') }
    // A click on a focusable non-activating panel: it becomes key by itself.
    click () { if (this.focusable) { this.key = true; this.emit('focus') } }
  }
  const screen = Object.assign(new EventEmitter(), {
    getAllDisplays: () => [display],
    getPrimaryDisplay: () => display,
    getCursorScreenPoint: () => ({ ...cursor }),
  })
  const shortcuts = new Map()
  const globalShortcut = { register (acc, fn) { shortcuts.set(acc, fn); return true }, unregister (acc) { shortcuts.delete(acc) } }
  const session = { fromPartition: () => ({ setPermissionRequestHandler () {}, setPermissionCheckHandler () {} }) }
  return { BrowserWindow, screen, session, globalShortcut, shortcuts, windows, cursor }
}

function fakeIpc () {
  const handlers = {}
  return {
    on: (ch, fn) => { handlers[ch] = fn },
    handle: (ch, fn) => { handlers[ch] = fn },
    emit (ch, win, payload) { return handlers[ch]({ sender: win.webContents, senderFrame: { url: I.HTML_URL } }, payload) },
  }
}

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)) }

async function start (t, { platform = 'darwin' } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  const electron = fakeElectron()
  const opened = []
  const state = widgetStateFrom(fixture)
  const feed = { isSignedIn: () => true, conversation: async () => ({ bot_id: 'manager', messages: [], pending: null }) }
  const island = I.createIslandController({
    store: { get: () => state, onChange: () => () => {} },
    prefs: createPrefs({ platform }),
    feed,
    getMainWindow: () => null,
    openBot: (id) => opened.push(['openBot', id]),
    openApp: () => opened.push(['openApp']),
    platform,
    electron,
  })
  const ipc = fakeIpc()
  island.registerIpc(ipc)
  island.sync()
  await flush()
  const win = electron.windows.at(-1)
  ipc.emit('cma-island:ready', win)
  // The pill's hit area, as the page reports it; the pointer starts over it.
  ipc.emit('cma-island:hit-rects', win, [{ x: 0, y: 0, width: win.bounds.width, height: win.bounds.height }])
  electron.cursor.x = win.bounds.x + 10
  electron.cursor.y = win.bounds.y + 10
  t.mock.timers.tick(40)
  return { island, ipc, win, electron, opened }
}

test('macOS: the pointer over the island makes it focusable, so a click gives it the keyboard by itself', async (t) => {
  const { island, win, electron } = await start(t)
  assert.equal(win.focusable, true, 'focusable while the pointer is over it')
  electron.cursor.x = -1000
  t.mock.timers.tick(40)
  assert.equal(win.focusable, false, 'and not once it leaves')
  island.destroy()
})

test('macOS: a click opens the composer in place — no focus(), no app, no main window', async (t) => {
  const { island, ipc, win, opened } = await start(t)
  win.click()
  ipc.emit('cma-island:compose', win)
  await flush()
  const layout = win.sent.filter(([c]) => c === 'cma-island:layout').at(-1)[1]
  assert.deepEqual([layout.composing, layout.focused], [true, true], 'open and typing-ready')
  assert.equal(win.focusCalls, 0, 'never focus(): that is what brings the app forward')
  assert.deepEqual(opened, [], 'the main window is left where it is')

  // Reading and answering a card: the same, in place.
  ipc.emit('cma-island:collapse', win)
  t.mock.timers.tick(40)
  win.click()
  ipc.emit('cma-island:activate', win)
  assert.equal(win.focusCalls, 0)
  assert.deepEqual(opened, [])
  island.destroy()
})

test('macOS: the global shortcut (no click to make it key) still focuses the composer', async (t) => {
  const { island, win, electron } = await start(t)
  const toggle = [...electron.shortcuts.values()][0]
  assert.ok(toggle, 'a shortcut is registered')
  toggle()
  assert.equal(win.focusCalls, 1)
  island.destroy()
})

test('macOS: a click that made it key without opening anything hands the keyboard back', async (t) => {
  const { island, win } = await start(t)
  win.click() // a drag of the pill, an empty spot
  t.mock.timers.tick(I.STRAY_KEY_MS + 10)
  assert.equal(win.blurs, 1, 'given back to the app the user was in')
  assert.equal(win.key, false)
  island.destroy()
})

test('only the island\'s Open … in app controls bring the app forward', async (t) => {
  const { island, ipc, win, opened } = await start(t)
  ipc.emit('cma-island:open-app', win)
  ipc.emit('cma-island:open-in-app', win, 'manager')
  assert.deepEqual(opened.map(([what]) => what), ['openApp', 'openBot'])
  island.destroy()
})

test('Windows: hovering does not make the island focusable; a click still focuses it as before', async (t) => {
  const { island, ipc, win } = await start(t, { platform: 'win32' })
  assert.equal(win.focusable, false)
  ipc.emit('cma-island:compose', win)
  assert.equal(win.focusCalls, 1)
  island.destroy()
})
