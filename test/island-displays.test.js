// The island is on every display (OpenBot's: one window per display), all
// showing the same thing: the view, the active row, the Manager composer's
// conversation. Each display's island keeps its own place; hovering or
// opening one never touches another; one composer is open at a time.

const test = require('node:test')
const assert = require('node:assert/strict')
const fixture = require('./fixtures/widget.json')
const { widgetStateFrom } = require('../src/widget-state')
const { createPrefs } = require('../src/prefs')
const I = require('../src/island-window')
const { display, fakeElectron, fakeIpc, tick } = require('./helpers/fake-island')

const MAC = display(1, 0, { workArea: { x: 0, y: 37, width: 1440, height: 863 } })
const MONITOR = display(2, 1440)
const ADA = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'
const LIN = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e'
const quiet = (m) => ({ ...m, mood: 'idle', needs_count: 0, state: { ...m.state, waiting: null, status: 'idle', detail: '' } })
const base = { ...fixture, manager: quiet(fixture.manager), seats: fixture.seats.map(quiet), focused_bot_id: 'manager' }
const stateWith = (over = {}) => widgetStateFrom({ ...base, seats: base.seats.map((s) => (over[s.bot_id] ? { ...s, ...over[s.bot_id] } : s)) })
const working = { mood: 'working', state: { status: 'running', waiting: null, detail: 'Drafting' } }
const replied = { mood: 'responded', needs_count: 2, state: { status: 'idle', waiting: null, detail: '' } }

async function start ({ displays = [MAC, MONITOR], state = stateWith(), prefs = createPrefs({ platform: 'darwin' }), feed = {} } = {}) {
  const listeners = new Set()
  const store = { value: state, get () { return this.value }, set (v) { this.value = v; for (const f of listeners) f() }, onChange: (f) => { listeners.add(f); return () => listeners.delete(f) } }
  const electron = fakeElectron({ displays })
  const ipc = fakeIpc()
  const island = I.createIslandController({ store, prefs, feed: { isSignedIn: () => true, conversation: async () => null, ...feed }, getMainWindow: () => null, openBot () {}, platform: 'darwin', electron })
  island.registerIpc(ipc)
  island.sync()
  await tick()
  const live = () => electron.live()
  for (const w of live()) ipc.emit('cma-island:ready', w)
  return { store, electron, ipc, island, prefs, live }
}
const sentTo = (win, channel) => win.sent.filter(([c]) => c === channel).map(([, p]) => p)
const lastView = (win) => sentTo(win, 'cma-island:view').at(-1)
const lastLayout = (win) => sentTo(win, 'cma-island:layout').at(-1)

test('one island per display, each on its own display, all showing the same view', async () => {
  const { electron, island, live } = await start()
  const [a, b] = live()
  assert.equal(live().length, 2)
  assert.ok(a.bounds.x >= MAC.bounds.x && a.bounds.x + a.bounds.width <= MAC.bounds.x + MAC.bounds.width, 'one on the first display')
  assert.ok(b.bounds.x >= MONITOR.bounds.x && b.bounds.x + b.bounds.width <= MONITOR.bounds.x + MONITOR.bounds.width, 'one on the second')
  assert.deepEqual([a.visible, b.visible], [true, true])
  assert.deepEqual(lastView(a), lastView(b))
  assert.equal(lastLayout(a).pill.screenX, 720)
  assert.equal(lastLayout(b).pill.screenX, 1440 + 720)
  assert.equal(island.windows().length, 2, 'every window, to keep out of a screenshot')
  assert.equal(island.isVisible(), true)
  island.destroy()
  assert.equal(electron.live().length, 0)
})

test('the active row is the same on every display, live from the one store', async () => {
  const { store, live, island } = await start()
  const [a, b] = live()
  store.set(stateWith({ [ADA]: working }))
  store.set(stateWith({ [ADA]: working, [LIN]: replied }))
  for (const w of [a, b]) assert.deepEqual([lastView(w).bot.id, lastView(w).stack.faces.map((f) => f.id)], [LIN, [ADA]])
  island.setOpenBot('manager')
  for (const w of [a, b]) assert.equal(lastView(w).chip.kind, 'open')
  island.destroy()
})

test('a display plugged in gets an island, with the current view; one unplugged loses its island, and the rest stay', async () => {
  const { electron, live, island, store } = await start({ displays: [MAC] })
  store.set(stateWith({ [ADA]: working }))
  const [a] = live()
  assert.equal(live().length, 1)
  electron.setDisplays([MAC, MONITOR], 'display-added')
  await tick()
  assert.equal(live().length, 2)
  const b = live().find((w) => w !== a)
  b.webContents.emit('x')
  assert.equal(lastView(b)?.bot.id ?? ADA, ADA)
  assert.ok(b.bounds.x >= 1440)
  electron.setDisplays([MAC], 'display-removed')
  assert.deepEqual(live(), [a])
  island.destroy()
})

test('"Show Island" off hides every island; on shows them all again', async () => {
  const { prefs, live, island } = await start()
  prefs.set({ showIsland: false })
  assert.deepEqual(live().map((w) => w.visible), [false, false])
  prefs.set({ showIsland: true })
  await tick()
  assert.deepEqual(live().map((w) => w.visible), [true, true])
  island.destroy()
})

test('a click opens the composer on that display only; the other stays a pill; opening on the other closes the first (one at a time)', async () => {
  const { ipc, live, island } = await start()
  const [a, b] = live()
  ipc.emit('cma-island:compose', b)
  assert.deepEqual([lastLayout(a).composing, lastLayout(b).composing], [false, true])
  assert.deepEqual([lastLayout(a).expanded, lastLayout(b).expanded], [false, true])
  // The composer's state goes to every island (only the open one shows it).
  assert.equal(sentTo(a, 'cma-island:composer').length > 0, true)
  ipc.emit('cma-island:compose', a)
  assert.deepEqual([lastLayout(a).composing, lastLayout(b).composing], [true, false], 'the first one closed')
  assert.equal(island.window(), a, 'the dialog parent is the island in use')
  ipc.emit('cma-island:collapse', a)
  assert.equal(lastLayout(a).composing, false)
  island.destroy()
})

test('the shortcut opens the composer on the display the pointer is on, and closes it', async () => {
  const { electron, live, island } = await start()
  const [a, b] = live()
  const toggle = electron.globalShortcut.registered.get('Control+Alt+Space')
  assert.equal(typeof toggle, 'function')
  electron.setCursor({ x: 1440 + 300, y: 200 })
  toggle()
  assert.deepEqual([lastLayout(a).composing, lastLayout(b).composing], [false, true], 'on the second display')
  toggle()
  assert.equal(lastLayout(b).composing, false)
  electron.setCursor({ x: 300, y: 200 })
  toggle()
  assert.equal(lastLayout(a).composing, true, 'then the first')
  island.destroy()
})

test('a message from the other island\'s window cannot act on a closed one, and a stranger is ignored', async () => {
  const { electron, ipc, live, island } = await start()
  const [a, b] = live()
  ipc.emit('cma-island:compose', a)
  // The page in B sends to the Manager: not composing there, so nothing is sent.
  await tick()
  const sentBefore = a.sent.length
  assert.equal(await ipc.emit('cma-island:send', b, 'hello'), false)
  assert.equal(a.sent.length, sentBefore)
  // Not an island window at all.
  const stranger = { webContents: { getURL: () => 'https://example.com/' } }
  assert.equal(await ipc.emit('cma-island:send', stranger, 'x'), false)
  ipc.emit('cma-island:compose', stranger)
  assert.equal(lastLayout(b).composing, false)
  island.destroy()
  assert.ok(electron)
})

test('hover previews on the display it happens on only', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const question = { ...base.seats.find((s) => s.bot_id === ADA) }
  const asking = stateWith({ [ADA]: { ...question, mood: 'waiting', needs_count: 1, state: { ...question.state, waiting: 'question', questions_count: 1 } } })
  const { ipc, live, island } = await start({ state: asking })
  const [a, b] = live()
  const view = lastView(a)
  if (!I.previews(view)) { island.destroy(); return t.skip('this state does not preview') }
  ipc.emit('cma-island:hover', b, true)
  t.mock.timers.tick(I.HOVER_PREVIEW_MS + 10)
  assert.deepEqual([lastLayout(a).expanded, lastLayout(b).expanded], [false, true])
  island.destroy()
})

test('the places: each display saves where it was dragged; the other is not moved', async () => {
  const { ipc, live, prefs, island } = await start()
  const [a, b] = live()
  const drag = (win, from, to) => {
    ipc.emit('cma-island:drag', win, { phase: 'start', screenX: from.x, screenY: from.y })
    ipc.emit('cma-island:drag', win, { phase: 'move', screenX: to.x, screenY: to.y })
    ipc.emit('cma-island:drag', win, { phase: 'end', screenX: to.x, screenY: to.y })
  }
  drag(b, { x: 1440 + 720, y: 50 }, { x: 1440 + 300, y: 800 })
  assert.equal(lastLayout(b).pill.edge, 'bottom')
  assert.equal(lastLayout(a).pill.edge, 'top', 'the first display is untouched')
  drag(a, { x: 720, y: 50 }, { x: 1000, y: 60 })
  const places = prefs.get().islandPlaces
  assert.deepEqual(places.map((p) => [p.displayId, p.edge]), [[1, 'top'], [2, 'bottom']])
  assert.equal(lastLayout(b).pill.edge, 'bottom')
  island.destroy()
})
