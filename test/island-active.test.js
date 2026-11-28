// The island mirrors the dock (Dave, t541u): the dock's active faces — a
// bot working, with something unread or waiting, or whose chat is open in
// the widget — show on the island as a stacked row, most recent first, with
// the dock's own badge fields; it moves when the dock's state (the store
// both windows share) or the widget's open chat changes, never on a poll.

const test = require('node:test')
const assert = require('node:assert/strict')
const fixture = require('./fixtures/widget.json')
const { widgetStateFrom } = require('../src/widget-state')
const { forBot } = require('../src/jelly-badge')
const A = require('../src/island-active')
const I = require('../src/island-window')

const ADA = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'
const LIN = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e'
const OPS = 'd4e5f6a7-b8c9-4d0e-9f1a-3b4c5d6e7f8a'
const quiet = (m) => ({ ...m, mood: 'idle', needs_count: 0, state: { ...m.state, waiting: null, status: 'idle', detail: '' } })
// A dock where nobody has anything: the manager, Ada and Lin, all idle.
const base = { ...fixture, manager: quiet(fixture.manager), seats: fixture.seats.map(quiet), focused_bot_id: 'manager' }
const stateWith = (over = {}) => widgetStateFrom({ ...base, seats: base.seats.map((s) => (over[s.bot_id] ? { ...s, ...over[s.bot_id] } : s)), ...(over.manager ? { manager: { ...base.manager, ...over.manager } } : {}) })
const working = { mood: 'working', state: { status: 'running', waiting: null, detail: 'Drafting' } }
const replied = { mood: 'responded', needs_count: 2, state: { status: 'idle', waiting: null, detail: '' } }

test('active means what makes the dock seat show a badge or the dots, or its chat open in the widget', () => {
  const state = stateWith({ [ADA]: working, [LIN]: replied })
  const ids = A.activeBots(state).map((f) => f.id)
  assert.deepEqual(ids.sort(), [ADA, LIN].sort())
  assert.deepEqual(A.activeBots(stateWith()), [], 'a quiet dock: nobody')
  assert.deepEqual(A.activeBots(stateWith(), { openBotId: ADA }).map((f) => [f.id, f.open]), [[ADA, true]], 'the open chat counts')
  assert.deepEqual(A.activeBots(stateWith({ [OPS]: working })), [], 'only the dock: an unpinned bot is not in the sidebar widget')
  // Each face carries the dock's own fields, so the page paints the same badge.
  const lin = A.activeBots(state).find((f) => f.id === LIN)
  assert.deepEqual(forBot(lin), { mode: 'unread', count: 2 })
  const ada = A.activeBots(state).find((f) => f.id === ADA)
  assert.deepEqual(forBot(ada), { mode: 'working', count: 0 })
  assert.equal(ada.working, true)
  // A count with nothing new (an idle mood) shows no badge in the dock, so it is not active here either.
  assert.deepEqual(A.activeBots(stateWith({ [ADA]: { needs_count: 3 } })), [])
})

test('most recent first: a bot is stamped when it becomes active or steps up; ties keep the dock order', () => {
  let recency = {}
  const s1 = stateWith({ [ADA]: working })
  recency = A.trackRecency(recency, s1, { now: 100 })
  const s2 = stateWith({ [ADA]: working, [LIN]: working })
  recency = A.trackRecency(recency, s2, { now: 200 })
  assert.deepEqual(A.activeBots(s2, { recency }).map((f) => f.id), [LIN, ADA], 'Lin started last: Lin leads')
  // Ada's reply arrives: a step up, Ada leads again.
  const s3 = stateWith({ [ADA]: replied, [LIN]: working })
  recency = A.trackRecency(recency, s3, { now: 300 })
  assert.deepEqual(A.activeBots(s3, { recency }).map((f) => f.id), [ADA, LIN])
  // Nothing changes: the order holds; a bot going quiet leaves.
  recency = A.trackRecency(recency, s3, { now: 400 })
  assert.equal(recency[ADA].at, 300)
  recency = A.trackRecency(recency, stateWith({ [LIN]: working }), { now: 500 })
  assert.deepEqual(Object.keys(recency), [LIN])
  // Opening a chat in the widget is a step up too.
  const s4 = stateWith({ [ADA]: working, [LIN]: working })
  recency = A.trackRecency(recency, s4, { now: 600 })
  recency = A.trackRecency(recency, s4, { openBotId: LIN, now: 700 })
  assert.equal(A.activeBots(s4, { recency, openBotId: LIN })[0].id, LIN)
  // No recency yet: the dock's order.
  assert.deepEqual(A.activeBots(s4).map((f) => f.id), [ADA, LIN])
})

test('the view: the lead plus the others as a row, up to three faces and +N; the open chat leads when nothing else does', () => {
  const state = stateWith({ manager: working, [ADA]: working, [LIN]: replied })
  const active = A.activeBots(state)
  const view = I.withActiveRow(I.islandView(state), active)
  assert.equal(view.bot.id, 'manager')
  assert.equal(view.mode, 'working')
  assert.deepEqual(view.stack.faces.map((f) => f.id), [ADA, LIN])
  assert.equal(view.stack.more, 0)
  const many = I.withActiveRow(view, [...active, { id: 'x1' }, { id: 'x2' }])
  assert.equal(many.stack.faces.length, A.MAX_STACK - 1)
  assert.equal(many.stack.more, 2)

  // Only a chat open in the widget: its face leads the pill, calmly.
  const open = I.islandView(stateWith(), { openBotId: ADA })
  assert.equal(open.idle, false)
  assert.equal(open.bot.id, ADA)
  assert.deepEqual(open.chip, I.OPEN_CHIP)
  assert.equal(open.mode, 'idle')
  // A working bot that is not focused now shows on the island (before: only the focused bot or a question did).
  const ada = I.islandView(stateWith({ [ADA]: working }))
  assert.equal(ada.bot.id, ADA)
  assert.equal(ada.mode, 'working')
  // Quiet: the calm idle pill, no row.
  const idle = I.withActiveRow(I.islandView(stateWith()), [])
  assert.equal(idle.idle, true)
  assert.deepEqual(idle.stack, { faces: [], more: 0 })
})

// The controller: driven by the shared store and the widget's open chat.
const { EventEmitter } = require('node:events')
const display = { id: 1, internal: false, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 25, width: 1440, height: 875 } }
function fakeElectron () {
  const windows = []
  class BrowserWindow extends EventEmitter {
    constructor (options) {
      super()
      this.visible = false
      this.bounds = { x: 0, y: 0, width: options.width, height: options.height }
      this.sent = []
      this.webContents = Object.assign(new EventEmitter(), { send: (c, p) => this.sent.push([c, p]), setWindowOpenHandler () {}, getURL: () => I.HTML_URL })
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
    setFocusable () {}
    focus () {}
    destroy () { this.emit('closed') }
  }
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => [display], getPrimaryDisplay: () => display, getCursorScreenPoint: () => ({ x: -1, y: -1 }) })
  const session = { fromPartition: () => ({ setPermissionRequestHandler () {}, setPermissionCheckHandler () {} }) }
  return { BrowserWindow, screen, session, windows }
}
function fakeIpc () {
  const handlers = {}
  return {
    on: (ch, fn) => { handlers[ch] = fn },
    handle: (ch, fn) => { handlers[ch] = fn },
    emit (ch, win, payload) { return handlers[ch]({ sender: win.webContents, senderFrame: { url: I.HTML_URL } }, payload) },
  }
}

test('live: a dock change or the widget opening a chat re-renders the row at once (no poll of its own)', async () => {
  const { createPrefs } = require('../src/prefs')
  const listeners = new Set()
  const store = { value: stateWith(), get () { return this.value }, set (v) { this.value = v; for (const f of listeners) f() }, onChange: (f) => { listeners.add(f); return () => listeners.delete(f) } }
  const electron = fakeElectron()
  const island = I.createIslandController({ store, prefs: createPrefs({ platform: 'darwin' }), feed: { isSignedIn: () => true }, getMainWindow: () => null, openBot () {}, platform: 'darwin', electron })
  const ipc = fakeIpc()
  island.registerIpc(ipc)
  island.sync()
  await new Promise((resolve) => setImmediate(resolve))
  const win = electron.windows.at(-1)
  ipc.emit('cma-island:ready', win)
  const last = () => win.sent.filter(([c]) => c === 'cma-island:view').at(-1)[1]
  assert.equal(last().idle, true)
  store.set(stateWith({ [ADA]: working }))
  assert.equal(last().bot.id, ADA)
  store.set(stateWith({ [ADA]: working, [LIN]: replied }))
  assert.deepEqual([last().bot.id, last().stack.faces.map((f) => f.id)], [LIN, [ADA]], 'Lin\'s reply is the newest: Lin leads, Ada behind')
  island.setOpenBot('manager')
  assert.deepEqual([last().bot.id, last().chip.kind, last().stack.faces.map((f) => f.id)], ['manager', 'open', [LIN, ADA]], 'the chat just opened in the widget leads; the others follow, newest first')
  island.setOpenBot(null)
  assert.deepEqual([last().bot.id, last().stack.faces.map((f) => f.id)], [LIN, [ADA]])
  island.destroy()
})
